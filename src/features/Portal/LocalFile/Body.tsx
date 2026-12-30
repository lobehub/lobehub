import { isDesktop } from '@lobechat/const';
import { getModelFormat } from '@lobechat/utils/modelPreview';
import type { MarkdownProps } from '@lobehub/ui';
import {
  Center,
  Empty,
  Flexbox,
  Icon,
  Image,
  Markdown,
  Text,
  toast,
  ToggleGroup,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CodeIcon, ExternalLinkIcon, EyeIcon, LoaderCircleIcon, RefreshCwIcon } from 'lucide-react';
import {
  lazy,
  memo,
  type MutableRefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext } from 'react-router';

import CodeEditorPane from '@/components/CodeEditorPane';
import { applyHtmlPreviewBaseUrl, InlineHtmlPreview, isHtmlFile } from '@/components/HtmlPreview';
import PictureSketch from '@/components/Skeleton/Sketch/Picture';
import type { ManagedDeviceWakeRefusal } from '@/features/ChatInput/ControlBar/reconnectDevice';
import { showManagedDeviceWakeRefusal } from '@/features/ChatInput/ControlBar/showManagedDeviceWakeError';
import FileLoading from '@/features/FileViewer/FileLoading';
import {
  PublishHtmlArtifactLiveBar,
  PublishHtmlArtifactProvider,
  PublishHtmlArtifactTrigger,
} from '@/features/Portal/LocalFile/PublishHtmlArtifactButton';
import { ManagedDeviceWakeEmptyState } from '@/features/WorkingDirectory/sources/ManagedDeviceWakeEmptyState';
import { useManagedDeviceActivity } from '@/features/WorkingDirectory/sources/useManagedDeviceActivity';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { localFileService } from '@/services/electron/localFileService';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { createLocalFileTabId, getLocalFileTabId } from '@/store/chat/slices/portal/helpers';
import { useDeviceList } from '@/store/device/useDeviceList';
import {
  type LocalFilePreviewTarget,
  useLocalFilePreview,
  useLocalFilePreviewStore,
} from '@/store/localFilePreview';
import { densityTokens } from '@/styles/density.stylex';
import {
  parseSkillMarkdownFrontmatter,
  parseSkillMarkdownMetadata,
  type SkillMarkdownMetadataItem,
} from '@/utils/skillMarkdown';

import { getFileExtension } from './Body.helpers';
import { useExplicitLocalFileOpen } from './explicitOpenTracker';
import { resolveLocalFileUnavailableReason } from './localFileDeviceState';
import MarkdownImage from './MarkdownImage';
import PreviewToolbar, { ToolbarActionButton, toolbarToggleClassNames } from './PreviewToolbar';
import UnsupportedPreview from './UnsupportedPreview';
import VideoPreview from './VideoPreview';

const ModelViewer = lazy(() => import('@/features/FileViewer/Renderer/Model'));
// Deferred: pulls in react-pdf, only needed once a binary document is opened.
const DocumentPreview = lazy(() => import('@/features/FileViewer/Renderer/Document'));

interface ImagePreviewProps {
  blob: Blob;
  filename: string;
}

const ImagePreview = memo<ImagePreviewProps>(({ blob, filename }) => {
  const [imageSrc, setImageSrc] = useState<string>();

  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob);
    setImageSrc(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [blob]);

  if (!imageSrc) return <PictureSketch />;

  return (
    <Center height={'100%'} style={{ overflow: 'auto' }} width={'100%'}>
      <Image
        alt={filename}
        objectFit={'contain'}
        src={imageSrc}
        style={{ maxWidth: '100%' }}
        variant={'borderless'}
      />
    </Center>
  );
});

ImagePreview.displayName = 'ImagePreview';

// ============== TextPreviewPane ==============

const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown']);

const frontmatterStyles = stylex.create({
  card: {
    marginBlockStart: '8px',
    marginBlockEnd: '12px',
    marginInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '8px',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  key: {
    flexShrink: 0,
    width: '96px',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  row: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: { 'default': '1px', ':last-child': 0 },
    borderBlockEndStyle: { 'default': 'solid', ':last-child': 'none' },
    borderBlockEndColor: { 'default': cssVar.colorBorderSecondary, ':last-child': 'currentColor' },
  },
  savingBar: {
    flexShrink: 0,
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  value: { minWidth: 0, fontSize: '12px', whiteSpace: 'pre-wrap' },
});

interface SkillFrontmatterPreviewCardProps {
  metadata: SkillMarkdownMetadataItem[];
}

const SkillFrontmatterPreviewCard = memo<SkillFrontmatterPreviewCardProps>(({ metadata }) => {
  if (metadata.length === 0) return null;

  return (
    <Flexbox className={stylex.props(frontmatterStyles.card).className} style={{ flexShrink: 0 }}>
      {metadata.map((item) => (
        <Flexbox
          horizontal
          align={'flex-start'}
          className={stylex.props(frontmatterStyles.row).className}
          key={item.key}
        >
          <Text className={stylex.props(frontmatterStyles.key).className}>{item.key}</Text>
          <Text className={stylex.props(frontmatterStyles.value).className}>{item.value}</Text>
        </Flexbox>
      ))}
    </Flexbox>
  );
});

SkillFrontmatterPreviewCard.displayName = 'SkillFrontmatterPreviewCard';

type TextPreviewMode = 'render' | 'raw';

const NO_TOPIC_KEY = '__no_topic__';

interface TextPreviewPaneProps {
  activeTopicId?: string | null;
  content: string;
  contentType?: string;
  deviceId?: string;
  ext: string;
  filePath: string;
  onReload?: () => Promise<unknown> | void;
  /** Ensure a sleeping cloud machine is online before saving a cached file. */
  onRequestDeviceOnline?: (action: 'reload' | 'save') => boolean;
  /** Called when a save starts; returns the commit for the saved body. */
  onSaveStart?: () => (savedContent: string) => void;
  readOnly?: boolean;
  reloading?: boolean;
  resourceBaseUrl?: string;
  sandboxTopicId?: string;
  topicId?: string;
  wakingForAction?: boolean;
  workingDirectory: string;
}

const TextPreviewPane = memo<TextPreviewPaneProps>(
  ({
    activeTopicId,
    content,
    contentType,
    deviceId,
    ext,
    filePath,
    onReload,
    onRequestDeviceOnline,
    onSaveStart,
    readOnly = false,
    reloading = false,
    resourceBaseUrl,
    sandboxTopicId,
    topicId,
    wakingForAction = false,
    workingDirectory,
  }) => {
    const { t } = useTranslation('chat');
    const isMarkdown = useMemo(() => MARKDOWN_EXTS.has(ext.toLowerCase()), [ext]);
    const isHtml = useMemo(
      () => isHtmlFile({ fileType: contentType, path: filePath }),
      [contentType, filePath],
    );
    const canRender = isMarkdown || isHtml;
    // Edit buffers are scoped by tab identity (device + working directory + path)
    // so the same path opened on two devices/workspaces keeps independent edits.
    const tabId = useMemo(
      () => createLocalFileTabId({ deviceId, filePath, workingDirectory }),
      [deviceId, filePath, workingDirectory],
    );
    const buffer = useChatStore(chatPortalSelectors.localFileBuffer(tabId));
    const setLocalFileBuffer = useChatStore((s) => s.setLocalFileBuffer);
    const saveLocalFile = useChatStore((s) => s.saveLocalFile);

    const editingValue = readOnly ? content : (buffer ?? content);

    const handleCodeChange = useCallback(
      (next: string) => {
        if (readOnly) return;

        if (next === content) {
          setLocalFileBuffer(tabId, undefined);
        } else {
          setLocalFileBuffer(tabId, next);
        }
      },
      [content, tabId, readOnly, setLocalFileBuffer],
    );

    const performSave = useCallback(async () => {
      if (readOnly) return;

      try {
        const commitSaved = onSaveStart?.();
        const saved = await saveLocalFile({ deviceId, filePath, workingDirectory });
        if (saved === undefined) return;
        // Update SWR cache BEFORE clearing the buffer, otherwise React will
        // briefly render with buffer cleared but content still stale, causing
        // CodeMirror to setValue and reset the cursor.
        commitSaved?.(saved);
        setLocalFileBuffer(tabId, undefined);
      } catch {
        /* swallow — surfacing handled elsewhere if needed */
      }
    }, [
      deviceId,
      filePath,
      onSaveStart,
      readOnly,
      saveLocalFile,
      setLocalFileBuffer,
      tabId,
      workingDirectory,
    ]);

    const handleSave = useCallback(async () => {
      if (readOnly) return;
      if (onRequestDeviceOnline?.('save')) return;
      await performSave();
    }, [onRequestDeviceOnline, performSave, readOnly]);

    const { body, frontmatter } = useMemo(
      () => (isMarkdown ? parseSkillMarkdownFrontmatter(editingValue) : { body: editingValue }),
      [isMarkdown, editingValue],
    );
    const frontmatterMetadata = useMemo(
      () => (frontmatter ? parseSkillMarkdownMetadata(frontmatter) : []),
      [frontmatter],
    );
    const markdownComponents = useMemo(
      () =>
        ({
          img: (props) => (
            <MarkdownImage
              {...props}
              deviceId={deviceId}
              markdownFilePath={filePath}
              topicId={topicId}
              workingDirectory={workingDirectory}
            />
          ),
        }) satisfies MarkdownProps['components'],
      [deviceId, filePath, topicId, workingDirectory],
    );

    const [modeByScope, setModeByScope] = useState<Record<string, TextPreviewMode>>({});
    const modeScopeKey = `${activeTopicId ?? NO_TOPIC_KEY}:${filePath}`;
    const mode = canRender ? (modeByScope[modeScopeKey] ?? 'render') : 'raw';
    const setMode = useCallback(
      (next: TextPreviewMode) => {
        setModeByScope((prev) => ({ ...prev, [modeScopeKey]: next }));
      },
      [modeScopeKey],
    );
    const showHtmlPreview = isHtml && mode === 'render';
    const showSourceView = showHtmlPreview || !(isMarkdown && mode === 'render');
    const [htmlPreviewRevision, setHtmlPreviewRevision] = useState(0);
    const handleReloadPreview = useCallback(async () => {
      await onReload?.();
      setHtmlPreviewRevision((prev) => prev + 1);
    }, [onReload]);
    // Electron's window-open handler denies blob: URLs, so the blob path only
    // works on web; desktop hands local files to the system default app instead,
    // and remote/sandbox files have no external route there.
    const canOpenExternal = isDesktop ? !deviceId && !sandboxTopicId : true;
    const handleOpenExternal = useCallback(() => {
      if (isDesktop) {
        void localFileService.openLocalFile({ path: filePath });
        return;
      }

      // A top-level blob: document inherits this app's origin, so untrusted HTML
      // must stay inside a sandboxed (no allow-same-origin) iframe wrapper.
      const html = applyHtmlPreviewBaseUrl(editingValue, resourceBaseUrl);
      const srcdoc = html.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      const shell = `<!doctype html><title>${filePath.split(/[/\\]/).at(-1) ?? ''}</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="allow-scripts allow-modals allow-popups" srcdoc="${srcdoc}"></iframe>`;
      const url = URL.createObjectURL(new Blob([shell], { type: 'text/html' }));
      window.open(url, '_blank', 'noopener,noreferrer');
      // Revoking immediately can abort the new window's document load — defer it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }, [editingValue, filePath, resourceBaseUrl]);

    return (
      <PublishHtmlArtifactProvider
        content={editingValue}
        deviceId={deviceId}
        filePath={filePath}
        sandboxTopicId={sandboxTopicId}
        topicId={activeTopicId}
        workingDirectory={workingDirectory}
      >
        <Flexbox flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
          <PublishHtmlArtifactLiveBar />
          {wakingForAction && (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(frontmatterStyles.savingBar).className}
              gap={6}
              paddingBlock={6}
              paddingInline={12}
            >
              <Icon spin icon={LoaderCircleIcon} />
              <span>{t('workingPanel.localFile.cloudWaking.savingNotice')}</span>
            </Flexbox>
          )}
          <PreviewToolbar
            deviceId={deviceId}
            path={filePath}
            rootPath={workingDirectory}
            actions={
              <>
                {isHtml && (
                  <ToolbarActionButton
                    icon={RefreshCwIcon}
                    loading={reloading}
                    title={t('workingPanel.localFile.preview.reload')}
                    onClick={handleReloadPreview}
                  />
                )}
                {canRender && (
                  <ToggleGroup
                    classNames={toolbarToggleClassNames}
                    value={mode}
                    variant={'outlined'}
                    options={[
                      {
                        icon: <EyeIcon size="1em" />,
                        label: t('workingPanel.localFile.preview.render'),
                        value: 'render',
                      },
                      {
                        icon: <CodeIcon size="1em" />,
                        label: t(
                          isHtml
                            ? 'workingPanel.localFile.preview.source'
                            : 'workingPanel.localFile.preview.raw',
                        ),
                        value: 'raw',
                      },
                    ]}
                    onChange={(value) => setMode(value as TextPreviewMode)}
                  />
                )}
                {isHtml && canOpenExternal && (
                  <ToolbarActionButton
                    icon={ExternalLinkIcon}
                    title={t('workingPanel.localFile.preview.openExternal')}
                    onClick={handleOpenExternal}
                  />
                )}
                <PublishHtmlArtifactTrigger />
              </>
            }
          />
          <Flexbox flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
            {/* The rendered-markdown branch scrolls here; the HTML preview and
                the code editor each own their scrolling, and the editor needs
                that so its gutter and status bar stay pinned. */}
            <div style={{ flex: 1, minHeight: 0, overflow: showSourceView ? 'hidden' : 'auto' }}>
              {isMarkdown && mode === 'render' ? (
                <>
                  <SkillFrontmatterPreviewCard metadata={frontmatterMetadata} />
                  <Markdown
                    components={markdownComponents}
                    style={{ paddingBlock: 8, paddingInline: 12 }}
                  >
                    {body}
                  </Markdown>
                </>
              ) : showHtmlPreview ? (
                <InlineHtmlPreview
                  baseUrl={resourceBaseUrl}
                  content={editingValue}
                  key={`${filePath}:${htmlPreviewRevision}`}
                />
              ) : (
                <CodeEditorPane
                  showStatusBar
                  filePath={filePath}
                  readOnly={readOnly}
                  value={editingValue}
                  onChange={readOnly ? undefined : handleCodeChange}
                  onSave={readOnly ? undefined : handleSave}
                />
              )}
            </div>
          </Flexbox>
        </Flexbox>
      </PublishHtmlArtifactProvider>
    );
  },
);

TextPreviewPane.displayName = 'TextPreviewPane';

// ============== ActiveFileView ==============

const RouterNavigateSync = memo<{ onNavigateRef: MutableRefObject<(path: string) => void> }>(
  ({ onNavigateRef }) => {
    const navigate = useWorkspaceAwareNavigate();
    useEffect(() => {
      onNavigateRef.current = (path: string) => navigate(path);
    }, [navigate, onNavigateRef]);
    return null;
  },
);

RouterNavigateSync.displayName = 'LocalFileRouterNavigateSync';

interface QueuedLocalFileOnlineEntry {
  deviceId: string;
  reload?: boolean;
  save?: boolean;
  tabId: string;
  target: LocalFilePreviewTarget;
}

const QueuedDeviceWakeRunner = memo<{
  deviceId: string;
  onOnline: (deviceId: string) => void;
  onWakeFailed: (
    deviceId: string,
    status: 'failed' | 'starting',
    refusal?: ManagedDeviceWakeRefusal,
  ) => void;
}>(({ deviceId, onOnline, onWakeFailed }) => {
  const { data: devices } = useDeviceList();
  const device = devices?.find((item) => item.deviceId === deviceId);
  const wake = useManagedDeviceWake(deviceId, { autoWake: true });

  useEffect(() => {
    if (!device?.online) return;
    onOnline(deviceId);
  }, [device?.online, deviceId, onOnline]);

  useEffect(() => {
    if (device?.online) return;
    if (wake.status !== 'failed' && wake.status !== 'starting') return;
    onWakeFailed(deviceId, wake.status, wake.refusal);
  }, [device?.online, deviceId, onWakeFailed, wake.refusal, wake.status]);

  return null;
});

QueuedDeviceWakeRunner.displayName = 'LocalFileQueuedDeviceWakeRunner';

interface ActiveFileViewProps {
  activeTopicId?: string | null;
  allowExternalFilePreview?: boolean;
  deviceId?: string;
  filePath: string;
  hasQueuedAction: boolean;
  onQueueOnlineAction: (entry: {
    action: 'reload' | 'save';
    deviceId: string;
    tabId: string;
    target: LocalFilePreviewTarget;
  }) => void;
  /** Read the file live from the topic's cloud sandbox instead of a filesystem. */
  sandboxTopicId?: string;
  topicId?: string;
  workingDirectory: string;
}

const ActiveFileView = memo<ActiveFileViewProps>(
  ({
    activeTopicId,
    allowExternalFilePreview,
    deviceId,
    filePath,
    hasQueuedAction,
    onQueueOnlineAction,
    sandboxTopicId,
    topicId,
    workingDirectory,
  }) => {
    const { t } = useTranslation('chat');

    const filename = filePath.split('/').at(-1) ?? '';
    const enabled = sandboxTopicId ? true : Boolean(workingDirectory) && (!!deviceId || isDesktop);
    const tabId = useMemo(
      () => createLocalFileTabId({ deviceId, filePath, sandboxTopicId, workingDirectory }),
      [deviceId, filePath, sandboxTopicId, workingDirectory],
    );
    const target = useMemo(
      () => ({
        allowExternalFile: allowExternalFilePreview,
        deviceId,
        filePath,
        sandboxTopicId,
        topicId,
        workingDirectory,
      }),
      [allowExternalFilePreview, deviceId, filePath, sandboxTopicId, topicId, workingDirectory],
    );
    const [useFetchPreview, beginSave, refreshPreview] = useLocalFilePreviewStore((s) => [
      s.useFetchPreview,
      s.beginSave,
      s.refreshPreview,
    ]);
    const { error, isHydrated, isLoading, isValidating } = useFetchPreview(target, enabled);
    const preview = useLocalFilePreview(enabled ? target : undefined);

    const { data: devices, isConfirmed: deviceConfirmed } = useDeviceList();
    const device = deviceId ? devices?.find((item) => item.deviceId === deviceId) : undefined;
    const explicitlyOpened = useExplicitLocalFileOpen(tabId);
    const needsFreshRead = !preview || (Boolean(error) && preview.type !== 'text');
    // The preview observes the machine passively: every wake below is asked for
    // once, by an explicit open or a save/reload, so a tab left open while the
    // machine goes back to sleep never re-wakes (and bills) it on its own.
    const wake = useManagedDeviceWake(deviceId && !sandboxTopicId ? deviceId : '', {
      autoWake: false,
    });
    const { retry: wakeDevice, sleeping: deviceSleeping, status: wakeStatus } = wake;
    const openWakeTabIdRef = useRef<string>(undefined);
    const wasDeviceOnlineRef = useRef<boolean | undefined>(device?.online);

    // Opening a remote file with nothing cached wakes the machine so the file
    // can load; a passively restored tab shows "Wake and open" instead.
    useEffect(() => {
      if (!deviceId || sandboxTopicId || !explicitlyOpened || !isHydrated || !needsFreshRead)
        return;
      if (openWakeTabIdRef.current === tabId || !deviceSleeping) return;
      openWakeTabIdRef.current = tabId;
      wakeDevice();
    }, [
      deviceId,
      deviceSleeping,
      explicitlyOpened,
      isHydrated,
      needsFreshRead,
      sandboxTopicId,
      tabId,
      wakeDevice,
    ]);

    useEffect(() => {
      const wasOnline = wasDeviceOnlineRef.current;
      wasDeviceOnlineRef.current = device?.online;
      if (
        wasOnline === false &&
        device?.online === true &&
        !hasQueuedAction &&
        (!preview || error)
      ) {
        void refreshPreview(target);
      }
    }, [device?.online, error, hasQueuedAction, preview, refreshPreview, target]);

    const handleSaveStart = useCallback(() => beginSave(target), [beginSave, target]);

    const requestDeviceOnline = useCallback(
      (action: 'reload' | 'save'): boolean => {
        if (!deviceId || sandboxTopicId || device?.online) return false;
        if (
          deviceSleeping ||
          wakeStatus === 'waking' ||
          wakeStatus === 'starting' ||
          wakeStatus === 'failed'
        ) {
          onQueueOnlineAction({ action, deviceId, tabId, target });
          // While another surface's wake is already in flight this joins it
          // instead of sending a second request, while QueuedDeviceWakeRunner
          // keeps the queued action alive across file tab switches.
          wakeDevice();
          return true;
        }
        return false;
      },
      [
        device?.online,
        deviceId,
        deviceSleeping,
        onQueueOnlineAction,
        sandboxTopicId,
        tabId,
        target,
        wakeDevice,
        wakeStatus,
      ],
    );

    const handleReload = useCallback(() => {
      if (requestDeviceOnline('reload')) return Promise.resolve();
      return refreshPreview(target);
    }, [refreshPreview, requestDeviceOnline, target]);

    // The persisted preview is still being read: paint nothing rather than a
    // skeleton that the cached text replaces a few frames later.
    if (isLoading && wakeStatus !== 'waking' && !deviceSleeping) {
      return isHydrated ? <FileLoading fileName={filePath} /> : null;
    }

    // Text previews are persisted (stale-while-revalidate): a transiently failed
    // background refresh keeps the cached text, while a deleted / denied file
    // evicts it in the store (so `preview` is gone). Any other preview type surfaces the error
    // (a deleted file / disconnected device), and so does a sandbox — a recycled
    // sandbox has no file left to show.
    if (!preview || (error && (sandboxTopicId || preview.type !== 'text'))) {
      const reason = resolveLocalFileUnavailableReason({
        device,
        deviceConfirmed,
        deviceId,
        sandboxTopicId,
        wake,
      });

      if (reason === 'checking') return <FileLoading fileName={filePath} />;

      if (reason !== 'error' && reason !== 'sandbox-unavailable') {
        return (
          <Center height={'100%'} padding={24} width={'100%'}>
            <ManagedDeviceWakeEmptyState
              deviceName={wake.deviceName}
              kind={reason}
              surface={'localFile'}
              onRetry={wakeDevice}
            />
          </Center>
        );
      }

      return (
        <Center height={'100%'} width={'100%'}>
          <Empty
            description={t(
              sandboxTopicId
                ? 'workingPanel.localFile.sandboxUnavailable'
                : 'workingPanel.localFile.error',
            )}
          />
        </Center>
      );
    }

    const format = getModelFormat(filename);
    if (preview.type === 'model' && format) {
      return (
        <Suspense fallback={<FileLoading fileName={filePath} />}>
          <ModelViewer
            format={format}
            source={preview.blob}
            fallback={(oversized) => (
              <UnsupportedPreview
                filePath={filePath}
                isLocalFile={isDesktop && !deviceId && !sandboxTopicId}
                oversized={oversized}
              />
            )}
          />
        </Suspense>
      );
    }

    if (preview.type === 'image') {
      return <ImagePreview blob={preview.blob} filename={filename} />;
    }

    if (preview.type === 'video') {
      return (
        <VideoPreview
          allowExternalFile={allowExternalFilePreview}
          filePath={filePath}
          key={filePath}
          revision={preview.revision}
          workingDirectory={workingDirectory}
        />
      );
    }

    if (preview.type === 'document') {
      return (
        <Suspense fallback={<FileLoading fileName={filePath} />}>
          {/* Key by source + path: without a remount, switching between two files of
              the same document type reuses the pane instance, whose local
              loading/parse state isn't reset on blob change — the previous file's
              rendered content lingers until the new one finishes. */}
          <DocumentPreview
            blob={preview.blob}
            contentType={preview.contentType}
            filePath={filePath}
            isLocalFile={!sandboxTopicId && !deviceId && isDesktop}
            key={`${sandboxTopicId ?? deviceId ?? 'local'}:${filePath}`}
          />
        </Suspense>
      );
    }

    if (preview.type !== 'text') {
      return (
        <UnsupportedPreview
          filePath={filePath}
          isLocalFile={!sandboxTopicId && !deviceId && isDesktop}
          oversized={preview.type === 'binary' && preview.oversized}
        />
      );
    }

    const ext = getFileExtension(filename);

    return (
      <TextPreviewPane
        activeTopicId={activeTopicId}
        content={preview.content}
        contentType={preview.contentType}
        deviceId={deviceId}
        ext={ext}
        filePath={filePath}
        // Remote files are now editable: saveLocalFile routes the write to the
        // device over RPC (writeProjectFile) just as local files go through IPC.
        // Sandbox files stay read-only — there is no write-back transport.
        readOnly={!!sandboxTopicId}
        reloading={isValidating || wakeStatus === 'waking'}
        resourceBaseUrl={preview.resourceBaseUrl}
        sandboxTopicId={sandboxTopicId}
        topicId={topicId}
        wakingForAction={hasQueuedAction && !device?.online}
        workingDirectory={workingDirectory}
        onReload={handleReload}
        onRequestDeviceOnline={requestDeviceOnline}
        onSaveStart={handleSaveStart}
      />
    );
  },
);

ActiveFileView.displayName = 'ActiveFileView';

// ============== Body ==============

const Body = memo(() => {
  const { t } = useTranslation('chat');
  const inRouter = useInRouterContext();
  const navigateRef = useRef<(path: string) => void>((path) => {
    window.location.assign(path);
  });
  const handleNavigate = useCallback((path: string) => navigateRef.current(path), []);
  const allOpenLocalFiles = useChatStore((s) => s.openLocalFiles);
  const openLocalFiles = useChatStore(chatPortalSelectors.openLocalFiles);
  const activeFile = useChatStore(chatPortalSelectors.currentLocalFile);
  const activeTopicId = useChatStore((s) => s.activeTopicId);
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);
  const saveLocalFile = useChatStore((s) => s.saveLocalFile);
  const setLocalFileBuffer = useChatStore((s) => s.setLocalFileBuffer);
  const [beginSave, refreshPreview] = useLocalFilePreviewStore((s) => [
    s.beginSave,
    s.refreshPreview,
  ]);

  const [queuedActions, setQueuedActions] = useState<Record<string, QueuedLocalFileOnlineEntry>>(
    {},
  );
  const queuedActionsRef = useRef(queuedActions);
  queuedActionsRef.current = queuedActions;

  useEffect(() => {
    if (!allOpenLocalFiles) return;
    const openTabIds = new Set(allOpenLocalFiles.map(getLocalFileTabId));
    setQueuedActions((prev) => {
      let changed = false;
      const next: Record<string, QueuedLocalFileOnlineEntry> = {};
      for (const [tabId, entry] of Object.entries(prev)) {
        if (openTabIds.has(tabId)) {
          next[tabId] = entry;
        } else {
          changed = true;
        }
      }
      if (changed) queuedActionsRef.current = next;
      return changed ? next : prev;
    });
  }, [allOpenLocalFiles]);

  const enqueueOnlineAction = useCallback(
    ({
      action,
      deviceId,
      tabId,
      target,
    }: {
      action: 'reload' | 'save';
      deviceId: string;
      tabId: string;
      target: LocalFilePreviewTarget;
    }) => {
      setQueuedActions((prev) => {
        const existing = prev[tabId];
        const next = {
          ...prev,
          [tabId]: {
            deviceId,
            reload: existing?.reload || action === 'reload',
            save: existing?.save || action === 'save',
            tabId,
            target,
          },
        };
        queuedActionsRef.current = next;
        return next;
      });
    },
    [],
  );

  const claimQueuedDeviceEntries = useCallback((targetDeviceId: string) => {
    const claimed: QueuedLocalFileOnlineEntry[] = [];
    const remaining: Record<string, QueuedLocalFileOnlineEntry> = {};
    for (const [tabId, entry] of Object.entries(queuedActionsRef.current)) {
      if (entry.deviceId === targetDeviceId) {
        claimed.push(entry);
      } else {
        remaining[tabId] = entry;
      }
    }
    if (claimed.length > 0) {
      queuedActionsRef.current = remaining;
      setQueuedActions(remaining);
    }
    return claimed;
  }, []);

  const handleQueuedDeviceOnline = useCallback(
    (onlineDeviceId: string) => {
      const claimed = claimQueuedDeviceEntries(onlineDeviceId);
      for (const entry of claimed) {
        if (entry.save) {
          void (async () => {
            try {
              const commitSaved = beginSave(entry.target);
              const saved = await saveLocalFile({
                deviceId: entry.target.deviceId,
                filePath: entry.target.filePath,
                workingDirectory: entry.target.workingDirectory,
              });
              if (saved !== undefined) {
                commitSaved(saved);
                setLocalFileBuffer(entry.tabId, undefined);
              }
            } catch (error) {
              console.error('[LocalFile] Failed to save queued file after device wake:', error);
              toast.error(
                error instanceof Error && error.message
                  ? error.message
                  : t('workingPanel.localFile.error'),
              );
            } finally {
              if (entry.reload) {
                void refreshPreview(entry.target);
              }
            }
          })();
        } else if (entry.reload) {
          void refreshPreview(entry.target);
        }
      }
    },
    [beginSave, claimQueuedDeviceEntries, refreshPreview, saveLocalFile, setLocalFileBuffer, t],
  );

  const handleQueuedDeviceWakeFailed = useCallback(
    (failedDeviceId: string, status: 'failed' | 'starting', refusal?: ManagedDeviceWakeRefusal) => {
      const claimed = claimQueuedDeviceEntries(failedDeviceId);
      if (claimed.length === 0) return;

      if (status === 'starting') {
        toast.warning(t('workingPanel.localFile.cloudWakeSlow.title'));
        return;
      }

      showManagedDeviceWakeRefusal(refusal, t, handleNavigate);
    },
    [claimQueuedDeviceEntries, handleNavigate, t],
  );

  const queuedDeviceIds = useMemo(
    () => Array.from(new Set(Object.values(queuedActions).map((item) => item.deviceId))),
    [queuedActions],
  );
  const activeTabId = useMemo(
    () => (activeFile ? getLocalFileTabId(activeFile) : undefined),
    [activeFile],
  );

  useEffect(() => {
    if (openLocalFiles.length > 0 && activeFile) return;

    clearPortalStack();
  }, [activeFile, clearPortalStack, openLocalFiles.length]);

  const { reportActivity } = useManagedDeviceActivity(activeFile?.deviceId);

  if (openLocalFiles.length === 0) return null;
  if (!activeFile) return null;

  return (
    <Flexbox
      flex={1}
      height={'100%'}
      style={{ minHeight: 0, overflow: 'hidden' }}
      onKeyDownCapture={reportActivity}
      onPointerDownCapture={reportActivity}
      onWheelCapture={reportActivity}
    >
      {inRouter && <RouterNavigateSync onNavigateRef={navigateRef} />}
      {queuedDeviceIds.map((queuedDeviceId) => (
        <QueuedDeviceWakeRunner
          deviceId={queuedDeviceId}
          key={queuedDeviceId}
          onOnline={handleQueuedDeviceOnline}
          onWakeFailed={handleQueuedDeviceWakeFailed}
        />
      ))}
      <ActiveFileView
        activeTopicId={activeTopicId}
        allowExternalFilePreview={activeFile.allowExternalFilePreview}
        deviceId={activeFile.deviceId}
        filePath={activeFile.filePath}
        hasQueuedAction={Boolean(activeTabId && queuedActions[activeTabId])}
        sandboxTopicId={activeFile.sandboxTopicId}
        topicId={activeFile.topicId}
        workingDirectory={activeFile.workingDirectory}
        onQueueOnlineAction={enqueueOnlineAction}
      />
    </Flexbox>
  );
});

Body.displayName = 'LocalFileBody';

export default Body;
