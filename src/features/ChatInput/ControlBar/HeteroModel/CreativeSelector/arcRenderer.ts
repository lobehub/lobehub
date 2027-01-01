/**
 * Paints the filled part of the effort dial in WebGL: a stardust material that
 * brightens and changes hue as the level gets more expensive, with light
 * streaks while a faster speed tier is on. The two special levels get scenes of
 * their own: Ultra burns as plasma throwing embers, Persistent strikes golden
 * lightning down the fill again and again, without end.
 *
 * The arc is unrolled into bar coordinates (angle → along, radius → across),
 * so the material is written once for a straight bar.
 */

const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

const FRAG = `
precision highp float;
uniform vec2 u_center;
uniform float u_radius, u_width, u_a0, u_a1, u_fill, u_tier, u_fast, u_dark, u_time, u_dpr;
/* Motion phases integrated on the CPU (phase += rate * dt): easing a rate then only
   changes how fast things move, never where they are, so slowing down decelerates. */
uniform float u_flow, u_drift, u_streak;
/* Eased 0..1 weights of the Ultra and Persistent scenes. */
uniform float u_ultra, u_persist;

float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return v;}
float sdBox(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
vec3 hex(float r,float g,float b){return vec3(r,g,b)/255.;}
/* A value that jumps ~14 times a second, so shapes seeded by it flicker. */
float jitV(float t){return floor(t*14.)*1.7;}

/* Palette of one tier: x along the fill (0..1). */
vec3 pal(float k,float x){
  vec3 a,b;
  if(k<.5){
    if(u_dark>.5){a=hex(70.,70.,74.);b=hex(236.,236.,240.);}else{a=hex(150.,150.,154.);b=hex(34.,34.,36.);}
  }else if(k<1.5){
    if(u_dark>.5){a=hex(60.,66.,110.);b=hex(150.,170.,255.);}else{a=hex(110.,118.,170.);b=hex(44.,64.,200.);}
  }else if(k<2.5){
    a=hex(55.,48.,163.);b=hex(139.,92.,246.);
  }else{
    a=hex(46.,16.,101.);b=hex(192.,38.,211.);
  }
  return mix(a,b,smoothstep(0.,1.,x));
}
vec3 palT(float t,float x){
  float k0=floor(t);
  return mix(pal(k0,x),pal(k0+1.,x),smoothstep(0.,1.,t-k0));
}

void main(){
  vec2 d=gl_FragCoord.xy-u_center;
  vec2 p=vec2((atan(d.x,d.y)-u_a0)*u_radius,length(d)-u_radius+u_width*.5);
  vec2 sz=vec2((u_a1-u_a0)*u_radius,u_width);
  vec2 uv=p/sz;
  float aa=.8*u_dpr;
  float px=p.x/u_dpr;
  float fillPx=max(u_fill*sz.x,sz.y);
  float dFill=sdBox(p-vec2(fillPx*.5,sz.y*.5),vec2(fillPx*.5,sz.y*.5),sz.y*.5);
  float inFill=1.-smoothstep(-aa,aa,dFill);
  float tierN=clamp(u_tier/3.,0.,1.);
  float hot=smoothstep(1.5,3.,u_tier);
  float fx=clamp(p.x/fillPx,0.,1.);
  vec3 amber=hex(255.,196.,70.);

  /* Stardust: a deep wash with drifting points; speed stretches them into streaks. */
  float n=fbm(vec2(px/40.-u_flow,uv.y*1.2));
  vec3 col=palT(u_tier,fx*.8+n*.3)*(u_tier<.5&&u_dark<.5?1.:.62+.35*n);
  float density=.10+.32*tierN+.08*u_fast;
  float stretch=1.+u_fast*5.;
  for(int L=0;L<3;L++){
    float fl=float(L);
    float cell=5.+fl*2.5;
    vec2 sp=vec2(px-u_drift*(6.+fl*5.),p.y/u_dpr+fl*13.7);
    vec2 id=floor(sp/cell);vec2 f=fract(sp/cell)-.5;
    float h=hash(id+fl*7.1);
    if(h>1.-density){
      vec2 o=vec2(hash(id+3.1),hash(id+9.7))-.5;
      vec2 q=(f-o*.6)*cell;q.x/=stretch;
      float r=.55+.6*hash(id+1.3)+.3*fl;
      float tw=.55+.45*sin(u_time*(2.+4.*h)+h*40.);
      col+=mix(vec3(1.),amber,u_fast*.35)*smoothstep(r,0.,length(q))*tw*(.7+.6*tierN);
    }
  }

  /* Speed: light streaks run toward the leading edge, which flares. */
  if(u_fast>.01){
    float band=floor(p.y/u_dpr/2.);
    float hb=hash(vec2(band,4.2));
    float s=fract(px/70.-u_streak*(1.1+hb)+hb*5.);
    col=mix(col,amber,pow(s,14.)*step(.45,hb)*.85*min(u_fast,1.));
    float edge=exp(-abs(px-fillPx/u_dpr+sz.y/u_dpr*.5)/5.);
    col+=amber*edge*.35*min(u_fast,1.)*(.6+.4*sin(u_time*18.));
  }

  /* Ultra: the fill burns, turbulent plasma racing to a white-hot leading edge. */
  if(u_ultra>.01){
    float f1=fbm(vec2(px/18.-u_flow*6.,uv.y*3.+u_flow*2.));
    float f2=fbm(vec2(px/9.-u_flow*10.,uv.y*5.-u_flow*3.));
    float heat=clamp(fx*.85+f1*.6-abs(uv.y-.5)*.7,0.,1.);
    vec3 plasma=mix(hex(90.,8.,60.),hex(255.,60.,120.),smoothstep(.1,.5,heat));
    plasma=mix(plasma,hex(255.,180.,90.),smoothstep(.45,.75,heat+f2*.2));
    plasma=mix(plasma,vec3(1.,.96,.9),smoothstep(.72,.95,heat+f2*.25));
    col=mix(col,plasma,u_ultra);
  }
  /* Persistent: golden lightning strikes down the fill, again and again. Each
     strike races from the start to the fill's end; bolts re-form ~14 times a
     second so they flicker. */
  float strike=fract(u_time*.7);
  if(u_persist>.01){
    vec3 gold=hex(255.,206.,64.);
    /* A charged violet-to-amber body with energy veins crawling through it. */
    vec3 pc=mix(hex(88.,36.,170.),hex(235.,140.,30.),smoothstep(.1,1.,fx*.7+n*.5))*(.7+.5*n);
    float vein=1.-abs(fbm(vec2(px/16.-u_time*1.5,uv.y*3.+jitV(u_time)))*2.-1.);
    pc+=gold*pow(vein,10.)*1.2;
    float lenPx=fillPx/u_dpr;
    float head=min(strike*2.6,1.)*lenPx;
    float flash=exp(-strike*9.);
    float lit=smoothstep(head+2.,head-6.,px);
    float jit=floor(u_time*14.);
    for(int b=0;b<2;b++){
      float fb=float(b);
      float y=.5+(fbm(vec2(px/(9.+fb*5.),jit*1.7+fb*11.))-.5)*(1.1-fb*.3);
      float dy=(uv.y-y)*sz.y/u_dpr;
      float w=lit*(1.-fb*.35)*(.75+.25*hash(vec2(jit,fb)));
      pc+=vec3(1.,.98,.9)*exp(-dy*dy/.35)*w*1.4;
      pc+=gold*exp(-dy*dy/5.)*w;
    }
    pc+=gold*.45*flash*lit;
    pc+=vec3(1.)*exp(-pow(px-head,2.)/18.)*(1.-step(1.,strike*2.6))*1.5;
    col=mix(col,pc,u_persist);
  }

  float a=inFill;
  vec3 outc=col*a;
  /* The two most expensive levels glow past the track. */
  float g=exp(-max(dFill,0.)/(7.*u_dpr))*(1.-inFill);
  float ga=g*(hot*(u_dark>.5?.55:.35)+min(u_fast,1.)*.08+u_persist*(.2+.5*exp(-strike*6.)))
    *(.75+.25*sin(u_time*2.+px*.05));
  vec3 glow=palT(u_tier,fx);
  glow=mix(glow,hex(255.,90.,110.),u_ultra);
  glow=mix(glow,hex(255.,200.,70.),u_persist);
  outc+=glow*ga;
  /* Ultra throws embers off the outer rim, rising away from the fill. */
  float ember=0.;
  float rim=(p.y-sz.y)/u_dpr;
  if(u_ultra>.01&&rim>0.&&rim<14.&&p.x<fillPx){
    vec2 ep=vec2(px/4.,rim/3.-u_flow*14.);
    float h=hash(floor(ep));
    if(h>.88)ember=smoothstep(.4,0.,length(fract(ep)-.5))*(1.-rim/14.)*u_ultra;
  }
  outc+=hex(255.,170.,80.)*ember;
  /* Persistent throws electric sparks off the rim, short jagged arcs that flicker. */
  float spark=0.;
  if(u_persist>.01&&rim>0.&&rim<12.&&p.x<fillPx){
    float jit=floor(u_time*14.);
    float cellX=floor(px/14.);
    float h=hash(vec2(cellX,jit));
    if(h>.82){
      float y=(fbm(vec2(rim/2.,cellX+jit))-.5)*8.;
      float dx=px-(cellX+.5)*14.-y;
      spark=exp(-dx*dx/.6)*(1.-rim/12.)*u_persist;
    }
  }
  outc+=hex(255.,220.,110.)*spark;
  /* Persistent overflows the whole dial: a wide golden halo round the full track,
     and a jagged bolt crawling its entire outline, inside and out. */
  float ring=0.;
  if(u_persist>.01){
    float dTrack=sdBox(p-sz*.5,sz*.5,sz.y*.5)/u_dpr;
    if(dTrack>0.){
      float jt=floor(u_time*14.);
      float jag=(fbm(vec2(px/7.+p.y/u_dpr/7.,jt*1.3))-.5)*7.;
      float bolt=exp(-pow(dTrack-3.5-jag,2.)/.5);
      // Faded out before the canvas edge, which would otherwise cut it straight.
      float halo=exp(-dTrack/9.)*(.45+.35*exp(-strike*5.))*smoothstep(14.,6.,dTrack);
      ring=(bolt*(.7+.3*hash(vec2(jt,2.)))+halo)*u_persist;
      outc+=mix(hex(255.,196.,60.),vec3(1.,.97,.85),bolt)*ring;
    }
  }
  gl_FragColor=vec4(outc,clamp(a+ga+ember+spark+ring,0.,1.));
}`;

export interface ArcGeometry {
  /** Centre, radius and track width in CSS px of the canvas. */
  centerX: number;
  centerY: number;
  /** Sweep, in degrees: 0 up, clockwise. */
  endDeg: number;
  radius: number;
  startDeg: number;
  width: number;
}

export interface ArcState {
  dark: boolean;
  /** 0 normal, 1 fast, 2 ultrafast. */
  fast: number;
  /** 0..1 along the sweep. */
  fill: number;
  /** A special level's own scene, or none. */
  scene: ArcScene;
  /** 0 everyday, 1 xhigh, 2 max, 3 ultra. */
  tier: number;
}

export type ArcScene = 'none' | 'persistent' | 'ultra';

/** A running arc painter: feed it targets; it eases toward them every frame. */
export interface ArcRenderer {
  dispose: () => void;
  update: (next: ArcState) => void;
}

const UNIFORMS = [
  'u_center',
  'u_radius',
  'u_width',
  'u_a0',
  'u_a1',
  'u_fill',
  'u_tier',
  'u_fast',
  'u_dark',
  'u_time',
  'u_dpr',
  'u_flow',
  'u_drift',
  'u_streak',
  'u_ultra',
  'u_persist',
] as const;

const compile = (gl: WebGLRenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(shader) ?? 'shader compile failed');
  return shader;
};

/**
 * Starts painting into `canvas` and returns a handle to feed it new targets.
 * Returns `undefined` when WebGL is unavailable, so the caller can draw a plain fill.
 */
export const createArcRenderer = (
  canvas: HTMLCanvasElement,
  geometry: ArcGeometry,
  initial: ArcState,
): ArcRenderer | undefined => {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
  });
  if (!gl) return;

  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? 'shader link failed');
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(
    UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]),
  );

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let target = initial;
  // Eased copies of the target, plus the integrated motion phases.
  const now = {
    ...initial,
    drift: 0,
    flow: 0,
    persist: initial.scene === 'persistent' ? 1 : 0,
    streak: 0,
    ultra: initial.scene === 'ultra' ? 1 : 0,
  };
  let last = performance.now();
  const t0 = last;
  let frame = 0;

  const draw = (time: number) => {
    const dt = Math.min((time - last) / 1000, 0.1);
    last = time;
    // Per-second rates: the fill sweeps (~180 ms), speed coasts (~350 ms).
    const ease = (rate: number) => (reduce ? 1 : 1 - Math.exp(-dt * rate));
    now.fill += (target.fill - now.fill) * ease(5.5);
    now.tier += (target.tier - now.tier) * ease(9);
    // Quick enough to follow a second tap mid-way, so turning fast off reverses at once.
    now.fast += (target.fast - now.fast) * ease(7);
    now.ultra += ((target.scene === 'ultra' ? 1 : 0) - now.ultra) * ease(6);
    now.persist += ((target.scene === 'persistent' ? 1 : 0) - now.persist) * ease(6);
    if (!reduce) {
      // Ultra churns faster; Persistent settles into a slow, steady pace.
      now.flow +=
        dt * (0.12 + 0.22 * now.tier + 0.55 * now.fast + 0.5 * now.ultra) * (1 - 0.6 * now.persist);
      now.drift += dt * (1 + now.fast * 3.5);
      now.streak += dt * (0.8 + now.fast * 0.9);
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(canvas.clientWidth * dpr);
    const height = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (now.fill > 0.002 || target.fill > 0) {
      const rad = Math.PI / 180;
      gl.uniform2f(u.u_center, geometry.centerX * dpr, height - geometry.centerY * dpr);
      gl.uniform1f(u.u_radius, geometry.radius * dpr);
      gl.uniform1f(u.u_width, geometry.width * dpr);
      gl.uniform1f(u.u_a0, geometry.startDeg * rad);
      gl.uniform1f(u.u_a1, geometry.endDeg * rad);
      gl.uniform1f(u.u_fill, now.fill);
      gl.uniform1f(u.u_tier, now.tier);
      gl.uniform1f(u.u_fast, now.fast);
      gl.uniform1f(u.u_dark, target.dark ? 1 : 0);
      gl.uniform1f(u.u_time, reduce ? 3 : (time - t0) / 1000);
      gl.uniform1f(u.u_dpr, dpr);
      gl.uniform1f(u.u_flow, reduce ? 3 : now.flow);
      gl.uniform1f(u.u_drift, reduce ? 3 : now.drift);
      gl.uniform1f(u.u_streak, reduce ? 3 : now.streak);
      gl.uniform1f(u.u_ultra, now.ultra);
      gl.uniform1f(u.u_persist, now.persist);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);

  return {
    dispose: () => {
      cancelAnimationFrame(frame);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
    update: (next: ArcState) => {
      target = next;
    },
  };
};
