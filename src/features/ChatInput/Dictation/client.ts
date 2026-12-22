import { type RealtimeAudioCapture, stopMediaStream } from './audio';
import { toClientError } from './clientErrors';
import type { DictationConnection, RealtimeAsrWebSocket } from './connection';
import { closeDictationSocket, closeUnadoptedSocket, connectDictationSession } from './connection';
import type {
  RealtimeAsrClientTimings,
  RealtimeAsrSessionResponse,
  RealtimeDictationErrorCode,
  RealtimeDictationSnapshot,
} from './contract';
import {
  isExtendedLimits,
  parseRealtimeAsrServerEvent,
  REALTIME_ASR_DEFERRED_LIMITS,
  REALTIME_ASR_LIMITS,
  RealtimeDictationError,
} from './contract';
import type { DictationAnchorSnapshot, DictationEditorAdapter } from './editor';
import { BoundedWebSocketFrameQueue } from './frameQueue';
import { attachDictationLifecycle } from './lifecycle';
import { DictationPrefetcher } from './prefetch';
import {
  DICTATION_EXTENDED_SESSION_MAX_MS,
  DICTATION_MAX_DURATION_MS,
  DICTATION_ROTATION,
  DICTATION_SINGLE_SESSION_MAX_MS,
} from './rotation';
import type { RealtimeDictationTiming, RealtimeDictationTimingStage } from './timing';
import { clearPerformanceMarks, getMonotonicNow, markPerformance, reportTiming } from './timing';
import { DictationTranscript } from './transcript';

export type { RealtimeAsrWebSocket } from './connection';
export type { RealtimeDictationTiming, RealtimeDictationTimingStage } from './timing';
export { REALTIME_DICTATION_PERFORMANCE_MARKS } from './timing';

export type DictationCancelReason = 'audio_interruption' | 'network_change' | 'user_cancelled';

export interface RealtimeDictationDependencies {
  createCapture: (stream: MediaStream) => Promise<RealtimeAudioCapture>;
  createSession: (signal: AbortSignal) => Promise<RealtimeAsrSessionResponse>;
  createWebSocket: (url: string) => RealtimeAsrWebSocket;
  editor: DictationEditorAdapter;
  now?: () => number;
  /** A dictation the user finished (stop, a click into the text, or the time limit). */
  onCompleted?: (text: string) => void;
  onTiming?: (timing: RealtimeDictationTiming) => void;
  requestMicrophone: () => Promise<MediaStream>;
  wallClockNow?: () => number;
}

const IDLE_SNAPSHOT: RealtimeDictationSnapshot = {
  retryable: false,
  status: 'idle',
};

const SOCKET_OPEN = 1;
const LEGACY_PREROLL_FRAMES = 2;

/** A session that was relieved by the next one and is draining its last transcript. */
interface RetiringSession {
  done: boolean;
  release: () => void;
  /** Resolves once the session is let go, whether it confirmed its end or not. */
  settled: Promise<void>;
  transcript: DictationTranscript;
}

export class RealtimeDictationClient {
  readonly #dependencies: RealtimeDictationDependencies;
  readonly #subscribers = new Set<() => void>();
  #acceptingAudio = false;
  #abortController?: AbortController;
  #activation?: Promise<void>;
  #anchor?: DictationAnchorSnapshot;
  #capture?: RealtimeAudioCapture;
  /** Committed text of earlier sessions in this dictation that have fully settled. */
  #carriedText = '';
  #closingSocket = false;
  #connectTimer?: ReturnType<typeof setTimeout>;
  #deferred = false;
  #discardText = false;
  /** The live session completed; waiting for relieved sessions to deliver their last words. */
  #draining = false;
  #editorFinalized = false;
  #finalTimer?: ReturnType<typeof setTimeout>;
  #lifecycleCleanup?: () => void;
  #microphoneStream?: MediaStream;
  #pendingFrames: ArrayBuffer[] = [];
  readonly #prefetcher: DictationPrefetcher;
  #queue?: BoundedWebSocketFrameQueue;
  #resolveActivation?: () => void;
  #handoverOnPause = false;
  #handovers = 0;
  #handingOver = false;
  #retiring: RetiringSession[] = [];
  #runId = 0;
  #sessionFrames = 0;
  #totalFrames = 0;
  #session?: RealtimeAsrSessionResponse;
  #snapshot = IDLE_SNAPSHOT;
  #socket?: RealtimeAsrWebSocket;
  #startedAt?: number;
  #terminalTransition = false;
  #timings: RealtimeAsrClientTimings = {};
  #transcript?: DictationTranscript;

  constructor(dependencies: RealtimeDictationDependencies) {
    this.#dependencies = dependencies;
    this.#prefetcher = new DictationPrefetcher({
      connect: (signal) => this.#connect(signal),
      now: () => this.#now(),
    });
  }

  getSnapshot = () => this.#snapshot;

  subscribe = (listener: () => void) => {
    this.#subscribers.add(listener);
    return () => this.#subscribers.delete(listener);
  };

  async prefetch() {
    if (this.#snapshot.status !== 'idle' && this.#snapshot.status !== 'error') return;
    await this.#prefetcher.prefetch();
  }

  async start() {
    if (this.#snapshot.status !== 'idle' && this.#snapshot.status !== 'error') return;

    const startedAt = this.#now();
    clearPerformanceMarks();
    markPerformance('start');
    await this.#releaseResources();
    this.#startedAt = startedAt;
    const runId = ++this.#runId;
    this.#editorFinalized = false;
    this.#discardText = false;
    this.#terminalTransition = false;
    this.#timings = {};
    const anchor = this.#dependencies.editor.begin(
      () => {
        void this.cancel('audio_interruption');
      },
      {
        onEscape: () => void this.discard(),
        onPlaceCaret: () => void this.stop(),
      },
    );
    if (!anchor) {
      this.#setError('AUDIO_CAPTURE_FAILED', true);
      return;
    }
    this.#anchor = anchor;

    this.#setSnapshot({ retryable: false, status: 'requesting_permission' });
    const abortController = new AbortController();
    this.#abortController = abortController;
    this.#activation = new Promise((resolve) => {
      this.#resolveActivation = resolve;
    });
    const connection = this.#takeConnection(runId, abortController.signal);
    connection.catch(() => undefined);
    const microphone = this.#requestMicrophone(runId);
    microphone.catch(() => undefined);
    const preparing = microphone.then((stream) =>
      this.#createCapture(runId, stream, abortController),
    );
    preparing.catch(() => undefined);
    // session.start goes out once the microphone is granted so the Provider
    // handshake overlaps capture setup.
    const activation = Promise.all([connection, microphone]).then(([connected]) => {
      if (runId === this.#runId) this.#activate(connected);
      else closeDictationSocket(connected.socket);
    });
    activation.catch(() => closeUnadoptedSocket(connection, (socket) => socket === this.#socket));

    try {
      const capture = await Promise.race([
        preparing,
        connection.then(() => new Promise<never>(() => undefined)),
      ]);
      if (runId !== this.#runId) {
        await capture.cancel().catch(() => undefined);
        return;
      }

      this.#acceptingAudio = true;
      await capture.start(this.#handleAudioFrame, () => {
        void this.#fail('AUDIO_CAPTURE_FAILED', true);
      });
      if (runId !== this.#runId) return;
      this.#timings.pressToMicMs = this.#elapsedSincePress();
      this.#setSnapshot({
        listeningStartedAt: this.#wallClockNow(),
        maxDurationMs: this.#maxDurationMs(),
        retryable: false,
        status: 'listening',
      });
      this.#lifecycleCleanup = attachDictationLifecycle({
        onInterrupted: () => void this.cancel('audio_interruption'),
        onOffline: () => void this.#fail('NETWORK_DISCONNECTED', true),
      });

      await activation;
    } catch (error) {
      if (runId !== this.#runId) return;
      const clientError = toClientError(error);
      await this.#fail(clientError.code, clientError.retryable);
    }
  }

  async stop() {
    if (this.#snapshot.status !== 'listening') return;

    this.#setSnapshot({ retryable: false, status: 'finalizing' });
    this.#handoverOnPause = false;
    try {
      await this.#capture?.stop();
      this.#acceptingAudio = false;
      await this.#waitForActivation();
      if (!this.#socket || !this.#queue) {
        throw new RealtimeDictationError('NETWORK_DISCONNECTED', true);
      }
      await this.#queue.waitForEmpty(
        this.#deferred ? this.#session!.limits.providerConnectTimeoutMs : 1000,
      );
      if (this.#socket.readyState !== SOCKET_OPEN) {
        throw new RealtimeDictationError('NETWORK_DISCONNECTED', true);
      }
      this.#socket.send(
        JSON.stringify({
          // Press timings describe the first session of a relayed dictation.
          ...(this.#deferred && this.#handovers === 0 ? { clientTimings: this.#timings } : {}),
          type: 'session.end',
        }),
      );
      this.#startFinalTimer();
    } catch (error) {
      const clientError = toClientError(error);
      await this.#fail(clientError.code, clientError.retryable);
    }
  }

  async cancel(reason: DictationCancelReason = 'user_cancelled') {
    const statusBeforeCancel = this.#snapshot.status;
    if (statusBeforeCancel === 'idle') return;

    this.#finalizeEditor();
    this.#acceptingAudio = false;
    if (
      (statusBeforeCancel !== 'listening' && statusBeforeCancel !== 'finalizing') ||
      this.#draining ||
      this.#socket?.readyState !== SOCKET_OPEN
    ) {
      await this.#complete();
      return;
    }

    this.#setSnapshot({ retryable: false, status: 'finalizing' });
    await this.#capture?.cancel().catch(() => undefined);
    this.#queue?.dispose();
    this.#socket.send(JSON.stringify({ reason, type: 'session.cancel' }));
    this.#startFinalTimer();
  }

  /** Cancel and take back everything this dictation typed. */
  async discard() {
    if (this.#snapshot.status === 'idle') return;
    this.#discardText = true;
    await this.cancel('user_cancelled');
  }

  async dispose() {
    ++this.#runId;
    this.#prefetcher.discard();
    this.#finalizeEditor();
    await this.#releaseResources();
    this.#setSnapshot(IDLE_SNAPSHOT);
  }

  async #takeConnection(runId: number, signal: AbortSignal): Promise<DictationConnection> {
    const prefetched = await this.#prefetcher.take();
    if (prefetched) return prefetched;
    const connected = await this.#connect(signal, (stage) => {
      if (runId === this.#runId) this.#recordTiming(stage);
    });
    this.#prefetcher.resetBackoff();
    return connected;
  }

  #connect(
    signal: AbortSignal,
    onAdmission?: (stage: 'admission' | 'admission_refresh') => void,
  ): Promise<DictationConnection> {
    return connectDictationSession({
      createSession: this.#dependencies.createSession,
      createWebSocket: this.#dependencies.createWebSocket,
      onAdmission,
      signal,
      wallClockNow: this.#dependencies.wallClockNow,
    });
  }

  #activate({ deferred, session, socket }: DictationConnection) {
    this.#session = session;
    this.#deferred = deferred;
    this.#transcript = new DictationTranscript({ ...this.#anchor!, sessionId: session.sessionId });
    this.#socket = socket;
    if (socket.readyState !== SOCKET_OPEN) {
      void this.#fail('NETWORK_DISCONNECTED', true);
      return;
    }
    socket.addEventListener('message', this.#handleMessage);
    socket.addEventListener('error', this.#handleSocketError);
    socket.addEventListener('close', this.#handleClose);

    if (deferred) {
      socket.send(JSON.stringify({ type: 'session.start' }));
      if (!this.#handingOver) this.#timings.pressToStartSentMs = this.#elapsedSincePress();
      this.#connectTimer = setTimeout(
        () => void this.#fail('PROVIDER_TIMEOUT', true),
        session.limits.providerConnectTimeoutMs + session.limits.authTimeoutMs,
      );
    }
    this.#queue = new BoundedWebSocketFrameQueue(socket, {
      maxFrames: deferred
        ? REALTIME_ASR_DEFERRED_LIMITS.maxPrerollFrames
        : session.limits.maxBufferedFrames,
    });
    // A legacy Gateway paces from its first frame and rejects a burst that
    // fills its queue before live frames follow.
    const pending = deferred
      ? this.#pendingFrames
      : this.#pendingFrames.slice(-LEGACY_PREROLL_FRAMES);
    this.#pendingFrames = [];
    // Flushed pre-roll counts against this session's Gateway frame budget.
    this.#sessionFrames = pending.length;
    if (!this.#handingOver) this.#recordTiming('ws_ready');
    this.#resolveActivation?.();
    if (
      this.#snapshot.status === 'listening' &&
      this.#snapshot.maxDurationMs !== this.#maxDurationMs()
    ) {
      this.#setSnapshot({ ...this.#snapshot, maxDurationMs: this.#maxDurationMs() });
    }
    for (const frame of pending) {
      if (!this.#queue.enqueue(frame)) {
        void this.#fail('BACKPRESSURE', true);
        return;
      }
    }
  }

  async #waitForActivation() {
    if (this.#queue) return;
    const limits = this.#session?.limits ?? REALTIME_ASR_LIMITS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#activation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new RealtimeDictationError('PROVIDER_TIMEOUT', true)),
            limits.authTimeoutMs + limits.providerConnectTimeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  #handleMessage = (message: MessageEvent) => {
    let event;
    try {
      event = parseRealtimeAsrServerEvent(message.data);
    } catch (error) {
      const clientError = toClientError(error);
      void this.#fail(clientError.code, clientError.retryable);
      return;
    }

    const result = this.#transcript?.accept(event);
    if (!result?.accepted) return;

    switch (event.type) {
      case 'session.ready': {
        if (this.#connectTimer) clearTimeout(this.#connectTimer);
        this.#connectTimer = undefined;
        break;
      }
      case 'transcript.partial':
      case 'transcript.final': {
        this.#timings.pressToFirstPartialMs ??= this.#elapsedSincePress();
        if (result.changed) this.#dependencies.editor.render(this.#dictatedText());
        if (event.type === 'transcript.final' && this.#handoverOnPause) void this.#handover();
        break;
      }
      case 'session.completed': {
        void this.#completeAfterRetiring();
        break;
      }
      case 'session.cancelled': {
        this.#finalizeEditor();
        void this.#complete();
        break;
      }
      case 'session.error': {
        void this.#fail(event.code, event.retryable);
        break;
      }
    }
  };

  #handleAudioFrame = (frame: ArrayBuffer) => {
    if (!this.#acceptingAudio) return;
    this.#totalFrames += 1;
    if (this.#totalFrames >= this.#frameBudget()) {
      // The last frame still goes out; stop() then flushes it and keeps the text.
      this.#acceptingAudio = false;
      void this.stop();
    }
    if (this.#queue) {
      if (!this.#queue.enqueue(frame)) {
        void this.#fail('BACKPRESSURE', true);
        return;
      }
      this.#sessionFrames += 1;
      this.#planHandover();
      return;
    }
    this.#pendingFrames.push(frame);
    if (this.#pendingFrames.length > REALTIME_ASR_DEFERRED_LIMITS.maxPrerollFrames) {
      void this.#fail('PROVIDER_TIMEOUT', true);
    }
  };

  #handleSocketError = () => {
    if (!this.#closingSocket) void this.#fail('NETWORK_DISCONNECTED', true);
  };

  #handleClose = () => {
    if (!this.#closingSocket && this.#snapshot.status !== 'idle') {
      void this.#fail('NETWORK_DISCONNECTED', true);
    }
  };

  /** A Gateway that granted the 5 minute profile carries the whole dictation alone. */
  #isExtendedSession() {
    return isExtendedLimits(this.#session?.limits);
  }

  #frameBudget() {
    if (this.#isExtendedSession()) return DICTATION_ROTATION.extendedSessionFrames;
    return this.#socket && !this.#deferred
      ? DICTATION_ROTATION.singleSessionFrames
      : DICTATION_ROTATION.totalFrames;
  }

  #maxDurationMs() {
    if (this.#isExtendedSession()) return DICTATION_EXTENDED_SESSION_MAX_MS;
    return this.#socket && !this.#deferred
      ? DICTATION_SINGLE_SESSION_MAX_MS
      : DICTATION_MAX_DURATION_MS;
  }

  #dictatedText() {
    return (
      this.#carriedText +
      this.#retiring.map(({ transcript }) => transcript.dictatedText).join('') +
      (this.#transcript?.dictatedText ?? '')
    );
  }

  #planHandover() {
    if (
      !this.#deferred ||
      this.#isExtendedSession() ||
      this.#handingOver ||
      this.#snapshot.status !== 'listening'
    ) {
      return;
    }
    // The current session can carry the dictation to its end on its own.
    const framesLeft = DICTATION_ROTATION.totalFrames - this.#totalFrames;
    if (DICTATION_ROTATION.hardHandoverFrames - this.#sessionFrames >= framesLeft) return;

    if (this.#sessionFrames === DICTATION_ROTATION.prewarmAfterFrames) {
      void this.#prefetcher.prefetch();
    }
    if (this.#sessionFrames >= DICTATION_ROTATION.hardHandoverFrames) {
      void this.#handover();
    } else if (this.#sessionFrames >= DICTATION_ROTATION.handoverAfterFrames) {
      this.#handoverOnPause = true;
    }
  }

  /**
   * Relieve the current session with a fresh one without pausing the
   * microphone: frames buffer as pre-roll until the next session takes them,
   * while the old session finishes its last segment in the background.
   */
  async #handover() {
    const socket = this.#socket;
    const transcript = this.#transcript;
    const queue = this.#queue;
    const abortController = this.#abortController;
    if (this.#handingOver || !socket || !transcript || !queue || !abortController) return;
    // Once the user stopped, the live session takes the dictation to its end.
    if (this.#snapshot.status !== 'listening') return;

    this.#handingOver = true;
    this.#handoverOnPause = false;
    const runId = this.#runId;
    this.#socket = undefined;
    this.#transcript = undefined;
    this.#queue = undefined;
    this.#activation = new Promise((resolve) => {
      this.#resolveActivation = resolve;
    });
    if (this.#connectTimer) clearTimeout(this.#connectTimer);
    this.#connectTimer = undefined;
    this.#retire(socket, transcript, queue, this.#handovers === 0);
    this.#handovers += 1;

    try {
      const connection = await this.#takeConnection(runId, abortController.signal);
      if (runId !== this.#runId) {
        closeDictationSocket(connection.socket);
        return;
      }
      if (!connection.deferred) {
        closeDictationSocket(connection.socket);
        throw new RealtimeDictationError('PROTOCOL_ERROR', false);
      }
      this.#activate(connection);
    } catch (error) {
      if (runId !== this.#runId) return;
      const clientError = toClientError(error);
      await this.#fail(clientError.code, clientError.retryable);
    } finally {
      if (runId === this.#runId) this.#handingOver = false;
    }
  }

  #retire(
    socket: RealtimeAsrWebSocket,
    transcript: DictationTranscript,
    queue: BoundedWebSocketFrameQueue,
    reportTimings: boolean,
  ) {
    socket.removeEventListener('message', this.#handleMessage);
    socket.removeEventListener('error', this.#handleSocketError);
    socket.removeEventListener('close', this.#handleClose);

    let resolveSettled: () => void = () => undefined;
    const entry: RetiringSession = {
      done: false,
      release: () => undefined,
      settled: new Promise((resolve) => {
        resolveSettled = resolve;
      }),
      transcript,
    };
    const settle = () => {
      if (entry.done) return;
      entry.done = true;
      entry.release();
      // Whatever the session last heard stays: a partial that never got its
      // final is still the user's words.
      while (this.#retiring[0]?.done) {
        this.#carriedText += this.#retiring.shift()!.transcript.dictatedText;
      }
    };
    const handleMessage = (message: MessageEvent) => {
      let event;
      try {
        event = parseRealtimeAsrServerEvent(message.data);
      } catch {
        settle();
        return;
      }
      const result = transcript.accept(event);
      if (!result.accepted) return;
      if (event.type === 'transcript.partial' || event.type === 'transcript.final') {
        if (result.changed) this.#dependencies.editor.render(this.#dictatedText());
        return;
      }
      if (
        event.type === 'session.completed' ||
        event.type === 'session.cancelled' ||
        event.type === 'session.error'
      ) {
        settle();
      }
    };
    const finalTimeoutMs =
      this.#session?.limits.finalTimeoutMs ?? REALTIME_ASR_LIMITS.finalTimeoutMs;
    // A relieved session that never confirms its end is let go with what it heard.
    const timer = setTimeout(settle, 1000 + finalTimeoutMs);
    entry.release = () => {
      clearTimeout(timer);
      queue.dispose();
      socket.removeEventListener('message', handleMessage);
      socket.removeEventListener('error', settle);
      socket.removeEventListener('close', settle);
      closeDictationSocket(socket);
      resolveSettled();
    };
    socket.addEventListener('message', handleMessage);
    socket.addEventListener('error', settle);
    socket.addEventListener('close', settle);
    this.#retiring.push(entry);

    void queue
      .waitForEmpty(1000)
      // A backlog still stuck after a second is dropped, so the queue can never
      // deliver audio behind session.end; the next session already has the mic.
      .catch(() => queue.dispose())
      .then(() => {
        if (entry.done || socket.readyState !== SOCKET_OPEN) return;
        socket.send(
          JSON.stringify({
            ...(reportTimings ? { clientTimings: this.#timings } : {}),
            type: 'session.end',
          }),
        );
      });
  }

  /**
   * The live session is done, but a session relieved just before the stop may
   * still owe its last final; keep the editor open until each one settles
   * (bounded by its own final timeout).
   */
  async #completeAfterRetiring() {
    if (this.#draining || this.#terminalTransition) return;
    this.#draining = true;
    const runId = this.#runId;
    if (this.#finalTimer) clearTimeout(this.#finalTimer);
    this.#finalTimer = undefined;
    const socket = this.#socket;
    if (socket) {
      // The Gateway may close the socket right after completing; that is not a failure.
      socket.removeEventListener('message', this.#handleMessage);
      socket.removeEventListener('error', this.#handleSocketError);
      socket.removeEventListener('close', this.#handleClose);
    }
    const retiring = this.#retiring.map(({ settled }) => settled);
    if (retiring.length > 0) {
      await Promise.all(retiring);
      if (runId !== this.#runId) return;
    }
    const text = this.#finalizeEditor();
    const completing = this.#complete();
    if (text) {
      try {
        this.#dependencies.onCompleted?.(text);
      } catch (error) {
        void error;
      }
    }
    await completing;
  }

  #wallClockNow() {
    return this.#dependencies.wallClockNow?.() ?? Date.now();
  }

  #startFinalTimer() {
    if (this.#finalTimer) clearTimeout(this.#finalTimer);
    const limits = this.#session?.limits;
    const providerPendingMs = limits && this.#connectTimer ? limits.providerConnectTimeoutMs : 0;
    const timeoutMs = (limits?.finalTimeoutMs ?? 5000) + providerPendingMs;
    this.#finalTimer = setTimeout(() => void this.#fail('FINAL_TIMEOUT', true), timeoutMs);
  }

  #now() {
    return this.#dependencies.now?.() ?? getMonotonicNow();
  }

  #elapsedSincePress() {
    const elapsed = Math.round(this.#now() - (this.#startedAt ?? this.#now()));
    return Math.min(
      this.#session?.limits.maxSessionMs ?? REALTIME_ASR_LIMITS.maxSessionMs,
      Math.max(0, elapsed),
    );
  }

  async #requestMicrophone(runId: number) {
    const stream = await this.#dependencies.requestMicrophone();
    if (runId !== this.#runId) {
      stopMediaStream(stream);
      throw new Error('dictation_start_cancelled');
    }

    this.#microphoneStream = stream;
    this.#recordTiming('permission');
    return stream;
  }

  async #createCapture(runId: number, stream: MediaStream, abortController: AbortController) {
    let capture: RealtimeAudioCapture;
    try {
      capture = await this.#dependencies.createCapture(stream);
    } catch (error) {
      abortController.abort();
      throw error;
    }

    if (runId === this.#runId) {
      this.#microphoneStream = undefined;
      this.#capture = capture;
      this.#recordTiming('capture');
    } else {
      await capture.cancel().catch(() => undefined);
    }
    return capture;
  }

  #recordTiming(stage: RealtimeDictationTimingStage) {
    if (this.#startedAt === undefined) return;
    reportTiming(stage, this.#now() - this.#startedAt, this.#dependencies.onTiming);
  }

  async #fail(code: RealtimeDictationErrorCode, retryable: boolean) {
    if (this.#terminalTransition) return;
    this.#terminalTransition = true;
    this.#finalizeEditor();
    ++this.#runId;
    await this.#releaseResources();
    this.#setError(code, retryable);
  }

  async #complete() {
    if (this.#terminalTransition) return;
    this.#terminalTransition = true;
    ++this.#runId;
    await this.#releaseResources();
    this.#setSnapshot(IDLE_SNAPSHOT);
  }

  async #releaseResources() {
    this.#acceptingAudio = false;
    this.#abortController?.abort();
    this.#abortController = undefined;
    this.#activation = undefined;
    this.#resolveActivation = undefined;
    this.#pendingFrames = [];
    if (this.#connectTimer) clearTimeout(this.#connectTimer);
    this.#connectTimer = undefined;
    if (this.#finalTimer) clearTimeout(this.#finalTimer);
    this.#finalTimer = undefined;
    this.#lifecycleCleanup?.();
    this.#lifecycleCleanup = undefined;
    this.#queue?.dispose();
    this.#queue = undefined;
    if (this.#microphoneStream) stopMediaStream(this.#microphoneStream);
    this.#microphoneStream = undefined;
    await this.#capture?.cancel().catch(() => undefined);
    this.#capture = undefined;
    if (this.#socket) {
      const socket = this.#socket;
      this.#closingSocket = true;
      socket.removeEventListener('message', this.#handleMessage);
      socket.removeEventListener('error', this.#handleSocketError);
      socket.removeEventListener('close', this.#handleClose);
      closeDictationSocket(socket);
      this.#socket = undefined;
      this.#closingSocket = false;
    }
    for (const entry of this.#retiring.splice(0)) {
      entry.done = true;
      entry.release();
    }
    this.#carriedText = '';
    this.#draining = false;
    this.#handingOver = false;
    this.#handoverOnPause = false;
    this.#handovers = 0;
    this.#sessionFrames = 0;
    this.#totalFrames = 0;
    this.#anchor = undefined;
    this.#deferred = false;
    this.#session = undefined;
    this.#startedAt = undefined;
    this.#transcript = undefined;
  }

  #setError(code: RealtimeDictationErrorCode, retryable: boolean) {
    this.#setSnapshot({ errorCode: code, retryable, status: 'error' });
  }

  #finalizeEditor() {
    if (this.#editorFinalized) return;
    this.#editorFinalized = true;
    this.#transcript?.discardPartial();
    const text = this.#discardText ? '' : this.#dictatedText();
    this.#dependencies.editor.finalize(text);
    return text;
  }

  #setSnapshot(snapshot: RealtimeDictationSnapshot) {
    this.#snapshot = snapshot;
    for (const subscriber of this.#subscribers) subscriber();
  }
}
