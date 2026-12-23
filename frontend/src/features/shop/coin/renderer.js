import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { enamel, relief } from "./mark";

// 同一把刀模压在正背两面。坐标沿用 Evo 的 1024 方形画布，局部 Z 轴垂直于币面。
function geometry() {
  const parts = [];
  const sides = 192;
  function add(geo, finish) {
    if (geo.index) geo = geo.toNonIndexed();
    geo.deleteAttribute("uv");
    geo.setAttribute("finish", new T.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(finish), 1));
    parts.push(geo);
  }
  function stamp(points, z, depth, bevel, finish, hole) {
    const shape = new T.Shape(points);
    if (hole) shape.holes.push(new T.Path(hole.reverse()));
    const solid = new T.ExtrudeGeometry(shape, {
      depth, bevelEnabled: bevel > 0, bevelSegments: 2, bevelSize: bevel, bevelThickness: bevel,
    });
    add(solid.translate(0, 0, z), finish);
  }
  const circle = (r) => Array.from({ length: sides }, (_, index) => {
    const a = index * 2 * Math.PI / sides;
    return new T.Vector2(Math.cos(a) * r, Math.sin(a) * r);
  });
  const fromMark = (points) => points.map(([x, y]) => new T.Vector2(x - 512, 512 - y));

  add(new T.CircleGeometry(420, sides).translate(0, 0, 36), 0);
  stamp(circle(473), 33, 11, 6, 1, circle(415));
  stamp(circle(403), 34, 9, 4, 1, circle(398));
  stamp(fromMark(relief), 36, 17, 6, 2);
  const inset = fromMark(enamel).map((v, i) => v.add(new T.Vector2(
    i === 0 || i === 3 ? 4 : -6, i < 2 ? -5 : 5,
  )));
  stamp(inset, 58, 1, 1.5, 3);
  for (const face of parts.slice()) parts.push(face.clone().rotateY(Math.PI));

  // 齿边按真实轮廓挤出，转到侧面时各个斜面分别反射灯箱。
  const teeth = Array.from({ length: 176 * 4 }, (_, i) => {
    const a = i * 2 * Math.PI / (176 * 4);
    const r = i % 4 < 2 ? 478 : 469;
    return new T.Vector2(Math.cos(a) * r, Math.sin(a) * r);
  });
  stamp(teeth, -34, 68, 0, 4);
  return mergeGeometries(parts);
}

// 浮雕接触阴影仅生成一次，直接复用标志的矢量轮廓。
function reliefShadow() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 1024, 1024);
  ctx.beginPath();
  relief.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fillStyle = ctx.shadowColor = "#000";
  ctx.shadowOffsetX = 7;
  ctx.shadowOffsetY = 15;
  ctx.shadowBlur = 22;
  ctx.fill();
  ctx.shadowBlur = 8;
  ctx.fill();
  return new T.CanvasTexture(canvas);
}

const vertexShader = `
  attribute float finish;
  varying float surface;
  varying vec3 point, eye, nrm;
  void main(){
    surface = finish;
    point = position;
    vec4 view = modelViewMatrix * vec4(position, 1.);
    eye = -view.xyz;
    nrm = normalMatrix * normal;
    gl_Position = projectionMatrix * view;
  }
`;

// 灯箱反射由观察方向和各个面的法线求出，拉丝纹理跟随币面旋转。
const fragmentShader = `
  varying float surface;
  varying vec3 point, eye, nrm;
  uniform sampler2D occlusion;
  float hash(vec2 uv) {
    vec3 p = fract(vec3(uv.xyx)*.1031);
    p += dot(p,p.yzx+33.33);
    return fract((p.x+p.y)*p.z);
  }
  float softBox(float x, float width){
    return exp(-x*x/(width*width));
  }
  void main() {
    vec3 N=normalize(nrm), V=normalize(eye);
    vec3 R=reflect(-V,N);
    vec2 p=vec2(point.x * sign(point.z), point.y)/480.;
    float r=length(p);
    float grain=hash(floor(p*420.))-.5;
    float strength=clamp(1.6/length(fwidth(point.xy)),.24,1.);
    float sun=dot(N,normalize(vec3(-.60,.77,.50)));
    float x=R.x*.92+R.y*.38;
    float y=R.y*.87-R.x*.49;
    float gloss=.19+.20*R.y+.13*sun+.15*R.z
      +.70*softBox(x+.74,.16)+.61*softBox(y-.62,.18)
      +.85*softBox(y+.44,.08)+.88*softBox(x-.79,.10)
      +.73*softBox(x+.22,.07)+.55*softBox(y+.91,.045);
    vec3 metal=vec3(.99,.98,1.01)*gloss+vec3(.035,.045,.058);
    metal+=vec3(.06,.25,.47)*softBox(R.x-.91,.14)*(1.-max(0.,N.z));
    vec3 color=metal;
    if(surface<.5){
      // 黑色嵌面与内圈阴影。
      float dark=.13+.077*(p.y-p.x*.60)+.045*gloss+grain*.073*strength;
      dark*=.26+.74*texture2D(occlusion, p*480./1024.+.5).r;
      dark*=1.-.68*smoothstep(.704,.833,r);
      color=vec3(.96,.97,1.12)*dark;
    }else if(surface<1.5 && r>.857 && r<.986 && abs(point.z)>43.9){
      // 外环沿圆周拉丝。四道刻度保持与 E 的斜切方向一致。
      float a=atan(p.y,p.x)+x*.47;
      float sweep=.62+.21*cos(4.*a)+.095*sin(8.*a+1.)+.11*sun;
      float lines=hash(vec2(floor(r*625.),3.))-.5;
      float value=sweep+(.16*lines+.09*grain)*strength;
      vec2 tick=vec2(abs(p.x-(p.y-sign(p.y)*.924)*.571),abs(abs(p.y)-.924));
      vec2 side=vec2(abs(p.y-(p.x-sign(p.x)*.924)*.84),abs(abs(p.x)-.924));
      float slot=min(max(tick.x/1.14,tick.y*.28),max(side.x/1.35,side.y*.28));
      value+=.26*softBox(slot-.014,.004);
      value=mix(.12,value,smoothstep(.008,.013,slot));
      value+=.13*softBox(r-.98,.003);
      color=vec3(1.,.985,.99)*value;
    }else if(surface>1.5 && surface<2.5 && abs(point.z)>58.95){
      float lines=hash(vec2(floor(p.y*484.),floor(p.x*6.)))-.5;
      float sweep=softBox(p.x+.21+x*.48+p.y*.35,.20);
      float value=.62+.09*sun+.24*sweep+.18*softBox(p.x+.5-x*.05,.08);
      color=vec3(1.,.99,1.)*(value+(.115*lines+.055*grain)*strength);
    }else if(surface>2.5 && surface<3.5){
      color=vec3(.015,.44,.94)+vec3(.02,.10,.04)*p.y;
      color+=vec3(.32,.26,.10)*softBox(p.y-p.x*.35+.13*x-.44,.068);
    }else if(surface>3.5){
      color*=.64+.2*sun;
      color+=vec3(0.,.16,.34)*smoothstep(.0,.95,p.x)*softBox(p.y-.24,.48);
    }
    gl_FragColor=vec4(color,1.);
  }
`;

export function createCoinRenderer(canvas) {
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
  if (!context) throw new Error("WebGL 2 unavailable");
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true });
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(12, 1, 100, 6000);
  camera.position.z = 4910;
  const shadow = reliefShadow();
  const material = new T.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { occlusion: { value: shadow } } });
  const coin = new T.Mesh(geometry(), material);
  scene.add(coin);
  return {
    draw(yaw, tilt) {
      const size = Math.min(1024, Math.round(canvas.clientWidth * Math.min(2.5, devicePixelRatio + .75)));
      if (!size) return;
      if (canvas.width !== size || canvas.height !== size) renderer.setSize(size, size, false);
      coin.rotation.set(tilt, yaw, 0, "XYZ");
      renderer.render(scene, camera);
    },
    dispose() {
      coin.geometry.dispose();
      material.dispose();
      shadow.dispose();
      renderer.dispose();
      if (!context.isContextLost()) renderer.forceContextLoss();
    },
  };
}
