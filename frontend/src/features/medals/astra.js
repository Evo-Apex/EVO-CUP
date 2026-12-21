import * as T from "three";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import fontData from "three/examples/fonts/helvetiker_bold.typeface.json";

const font = new FontLoader().parse(fontData);
const PI = Math.PI,
  rad = PI / 180,
  sin = Math.sin,
  cos = Math.cos;
const shader = {
  vertexShader: `
    attribute vec4 alloy;
    out vec3 bary;
    varying vec4 metal;
    varying vec3 p,eye,nrm;
    void main(){
      p=position; metal=alloy;
      int edgeIndex=gl_VertexID%3;
      bary=vec3(edgeIndex==0?1.:0.,edgeIndex==1?1.:0.,edgeIndex==2?1.:0.);
      vec4 v=modelViewMatrix*vec4(position,1.);
      eye=-v.xyz; nrm=normalMatrix*normal;
      gl_Position=projectionMatrix*v;
    }`,
  fragmentShader: `

  in vec3 bary;
  varying vec4 metal;
  varying vec3 p,eye,nrm;
  float hash(vec2 v){
    vec3 v3=fract(vec3(v.xyx)*.1031);
    v3+=dot(v3,v3.yzx+33.33);
    return fract((v3.x+v3.y)*v3.z);
  }
  float band(float x,float width){return exp(-x*x/(width*width));}
  void main(){
    vec3 N=normalize(nrm), V=normalize(eye);
    float face=abs(N.z);
    vec3 R=reflect(-V,N);
    vec2 xy=p.xy;
    float f=metal.w;
    float grain=hash(floor(xy*vec2(6.,7.)+p.z*4.))-.5;
    float lines=hash(floor(vec2(xy.x*.062,xy.y*5.5+xy.x*.6)))-.5;
    float ring=sin(length(xy)*8.8);
    float wire=clamp(1.-length(fwidth(xy))*.47,.12,1.);
    #ifdef LAUREL
    float tooth=(grain*.105+lines*.095+ring*.004)*wire;
    #else
    float tooth=(grain*.128+lines*.10+ring*.016)*wire;
    #endif
    float x=R.x, y=R.y, z=R.z;
    float a=y*.81-x*.59 + tooth*.16;
    float k=x*.87+y*.49;
    float luma=.24+.19*y+.07*z;
    luma+=.69*band(a-.57,.22)+.72*band(a-.35,.08)+.42*band(a+.31,.11);
    luma+=.33*band(a+.68,.04)+.63*band(k+.48,.18)+.65*band(k-.74,.09);
    luma+=.84*band(k+.85,.034)+.43*band(k-.92,.042);
    luma+=.36*band(y+.9,.05)+.64*band(y-.98,.027);
    luma+=.17*band(x-.04,.3);
    float b=(xy.y-xy.x*.78)*.008;
    float soft=.5+.32*sin(b*4.6+.4+x*4.)+.17*cos(b*8.+y*7.);
    float fres=pow(1.-abs(dot(N,V)),3.);
    vec3 base=metal.rgb;
    float lift=.45+max(0.,dot(N,normalize(vec3(-.4,.8,.65))))*.62;
    #ifdef LAUREL
    float shine=luma*.61+soft*.32+.25;
    #else
    float shine=luma*.73+soft*.36+.07;
    #endif
    vec3 tint=vec3(.93,.98,1.07)+vec3(.1,.02,-.09)*smoothstep(-.2,.6,x);
    vec3 color=base*(shine+tooth)*tint*lift;
    color+=max(0.,luma-1.04)*.48*mix(base,vec3(.97),.38);
    color+=vec3(.14,.19,.26)*fres;
    if(f<.5){ // oxidized, recessed metal
      color=base*(.52+.36*soft+.24*shine+tooth)*lift+.065*fres;
      color+=.015*grain;
    } else if(f>1.5 && f<2.5){ // polished enamel
      color=base*(.55+.28*luma+.32*soft)*lift+vec3(.22,.25,.3)*band(a-.34,.12)+.15*fres;
    } else if(f>2.5){ // gem
      color=base*(.7+.26*luma+.19*soft)+.4*max(0.,luma-1.1)+.06*fres;
    }
    #ifndef LAUREL
    {
      // Heights are measured on the model, so the plating follows the edge as it turns.
      float r=length(xy);
      float h=xy.y+.0028*xy.x*xy.x-2.;
      float sheen=sin(R.x*3.+R.y*2.+.02*xy.x);
      float depth=-h+3.*sheen;
      float relief=step(11.,p.z);
      float hub=step(20.5,p.z)*step(r,23.);
      float rim=step(85.,r);
      float edge=step(84.,r)*step(abs(p.z),5.3);
      float lettering=step(64.,r)*step(r,81.)*step(6.93,abs(p.z));
      float patina=step(.5,f);
      // 镀层沿齿边延伸，保留正面的金色包边和浮雕。
      float plating=smoothstep(-7.,20.,depth);
      plating*=1.-.95*rim*(1.-edge);
      plating*=1.-.95*relief;
      float diamond=smoothstep(16.,68.,depth);
      plating*=1.-hub;
      float brightness=clamp(base.r*1.1+.08,.12,1.);
      vec3 white=vec3(.89,.98,1.);
      vec3 aqua=vec3(.63,.91,.99);
      vec3 cyan=vec3(.22,.71,1.);
      vec3 diamondBlue=vec3(.065,.365,.91);
      vec3 plated=mix(white,aqua, .34+.29*sheen);
      plated=mix(plated,mix(diamondBlue,cyan,.48+.44*sheen),diamond);
      if(lettering>.5)plated=mix(plated,white,.8);
      if(patina<.5){
        color=mix(color,vec3(.022,.091,.183)*(.8+soft*.42+tooth)+.064*fres,plating);
      }else{
        vec3 cold=plated*(brightness*(shine*.75+.29+tooth)*(.18+.9*lift));
        cold+=vec3(.29,.59,.89)*max(0.,luma-.87)*.38;
        float streak=band(a+.19,.07)+.84*band(k-.36,.04);
        cold+=white*(.28*fres+.125*streak+.1*max(0.,sheen));
        cold+=lettering*vec3(.13,.15,.17);
        color=mix(color,cold,plating);
      }
      if(f>3.5){
        // Each triangular face reflects a different strip of the studio lighting.
        vec3 viewN=normalize(cross(dFdx(eye),dFdy(eye)));
        vec3 ray=reflect(-V,viewN);
        float s=dot(ray,normalize(vec3(-.7,1.,.3)));
        float t=dot(ray,normalize(vec3(.4,.4,1.)));
        vec3 baryWidth=max(fwidth(bary),vec3(.0003));
        vec3 edgeDist=bary/baryWidth;
        float seam=1.-smoothstep(.045,.82,min(edgeDist.x,min(edgeDist.y,edgeDist.z)));
        float across=dot(xy,vec2(.087,-.052))+ray.x*4.7+ray.y*3.3;
        float glint=.5+.5*sin(across);
        float flare=band(s-.23,.053)+band(t+.27,.052)+.65*band(s+.66,.05);
        float spec=band(s+.38,.046)+.78*band(t-.71,.043);
        float streak=band(cos(across+.6)-.24,.09);
        float sparkle=pow(max(0.,dot(ray,normalize(vec3(.28,.52,.81)))),78.);
        float bright=.19+.53*pow(abs(t),3.)+.32*band(s+.15,.31)+.19*glint;
        float internal=.5+.5*cos(3.5*across+ray.y*1.5);
        vec3 crystal=pow(base,vec3(1.33,1.27,1.08));
        color=crystal*(bright+.23*internal)+vec3(.42,.74,1.)*flare*.62;
        color+=vec3(.04,.17,.28)*spec+.035*fres+vec3(.012,.02,.045);
        color+=vec3(.69,.93,1.)*(sparkle+.3*streak*glint+.13*spec);
        color+=vec3(.72,.88,.99)*seam*(.09+.6*pow(glint,6.)+.32*flare);
        if(f>4.5)color=base*(.47+shine*.5)+flare*.25+seam*.12;
      }
    }
    #endif
    color+=max(vec3(0.),color-.79)*(-.33);
    gl_FragColor=vec4(color,1.);
  }`,
};
// 每段几何体的颜色最后一位（可选）区分氧化底、金属、切面和金箔。
const gold = "f5b762",
  warm = "ffdd93",
  copper = "b06b3e",
  bronze = "774224",
  brown = "341e160";
function buildMedal(laurel) {
  let parts = [],
    back = false;
  function add(g, col) {
    if (g.index) g = g.toNonIndexed();
    g.deleteAttribute("uv");
    const arr = new Float32Array(g.attributes.position.count * 4);
    const c = [0, 2, 4].map((i) => parseInt(col.slice(i, i + 2), 16) / 255).concat(Number(col[6] ?? 1));
    for (let i = 0; i < arr.length; i += 4) arr.set(c, i);
    g.setAttribute("alloy", new T.BufferAttribute(arr, 4));
    if (back) g.rotateY(PI);
    parts.push(g);
  }
  const circle = (r, n = 96, a = 0) =>
    Array.from({ length: n }, (_, i) => [r * sin(a + (2 * PI * i) / n), r * cos(a + (2 * PI * i) / n)]);
  const scale = (P, s, y = 0, x = 0) => P.map(([a, b]) => [a * s + x, b * s + y]);
  function shape(P, hole) {
    const S = new T.Shape(P.map(([x, y]) => new T.Vector2(x, y)));
    if (hole) S.holes.push(new T.Path(hole.map(([x, y]) => new T.Vector2(x, y)).reverse()));
    return S;
  }
  function solid(S, z, h, b, c, rot = 0, x = 0, y = 0) {
    const g = new T.ExtrudeGeometry(S, {
      depth: h,
      bevelEnabled: b > 0,
      bevelSegments: 2,
      bevelThickness: b * 0.84,
      bevelSize: b,
      curveSegments: 3,
    });
    g.rotateZ(rot).translate(x, y, z);
    add(g, c);
  }
  const plate = (P, z, h, b, c, H) => solid(shape(P, H), z, h, b, c);
  const disk = (r, z, h, b, c, n = 96, x = 0, y = 0) => plate(scale(circle(r, n), 1, y, x), z, h, b, c);
  const ring = (r, s, z, h, b, c, n = 96) => plate(circle(r, n), z, h, b, c, circle(s, n));
  const bar = (x, y, w, h, z, d, c, a = 0, b = 0.15) =>
    solid(
      shape([
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ]),
      z,
      d,
      b,
      c,
      a,
      x,
      y,
    );
  function radial(r, a, w, h, z, d, c, b = 0.12) {
    bar(r * sin(a), r * cos(a), w, h, z, d, c, -a, b);
  }
  function facet(A, B, C, c) {
    const g = new T.BufferGeometry();
    const normal = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    g.setAttribute(
      "position",
      new T.Float32BufferAttribute([...A, ...(normal < 0 ? C : B), ...(normal < 0 ? B : C)], 3),
    );
    g.computeVertexNormals();
    add(g, c);
  }
  function peak(P, z, tip, cols) {
    P.forEach((v, i) => facet([...v, z], [...P[(i + 1) % P.length], z], tip, cols[i % cols.length]));
  }
  function textShapes(str, size) {
    const S = font.generateShapes(str, size);
    const flat = new T.ShapeGeometry(S, 2);
    flat.computeBoundingBox();
    const { min, max } = flat.boundingBox;
    flat.dispose();
    return { S, w: max.x - min.x, h: max.y - min.y, dx: (min.x + max.x) / 2, dy: (min.y + max.y) / 2 };
  }
  function word(str, size, y, z, c, space = 1.1, x = 0, b = 0.085) {
    const chars = Array.from(str).map((s) => (s === " " ? { w: size * 0.4 } : textShapes(s, size)));
    let at = x - (chars.reduce((a, l) => a + l.w, 0) + space * (chars.length - 1)) / 2;
    chars.forEach((l) => {
      if (l.S) solid(l.S, z, 0.36, b, c, 0, at + l.w / 2 - l.dx, y - l.dy);
      at += l.w + space;
    });
  }
  function arc(str, r, size, z, c, step, lower = false, center = 0) {
    Array.from(str).forEach((ch, i) => {
      if (ch === " ") return;
      const { S, dx, dy } = textShapes(ch, size);
      const a = (i - (str.length - 1) * 0.5) * step * rad + center;
      const h = lower ? -r : r;
      const rot = lower ? a : -a;
      solid(
        S,
        z,
        0.46,
        0.105,
        c,
        rot,
        r * sin(a) - dx * cos(rot) + dy * sin(rot),
        h * cos(a) - dx * sin(rot) - dy * cos(rot),
      );
    });
  }
  function star(r, inner, n = 5, a = 0) {
    return Array.from({ length: n * 2 }, (_, i) => {
      const t = a + (i * PI) / n;
      return [sin(t) * (i % 2 ? inner : r), cos(t) * (i % 2 ? inner : r)];
    });
  }
  function logo(w, y, z, h, b, c, accent) {
    const a = w / 512;
    const paths = [
      [
        [256, 240],
        [384, 240],
        [384, 456],
        [664, 456],
        [600, 568],
        [384, 568],
        [384, 672],
        [568, 672],
        [504, 784],
        [256, 784],
      ],
      [
        [384, 240],
        [768, 240],
        [704, 352],
        [384, 352],
      ],
    ];
    paths.forEach((P, i) =>
      plate(
        P.map(([u, v]) => [(u - 512) * a + (i ? b * 2.6 : 0), (512 - v) * a + y]),
        z,
        h,
        b,
        i ? accent : c,
      ),
    );
  }
  function crystalBed(reverse = false) {
    let state = 21957;
    const rand = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const white = ["eefaff4", "81c4ec4", "c6e9ff4", "437eab4", "b9e8ff4"];
    const blue = ["2a94df4", "1666cc4", "1139674", "2d6cb34", "72dcff4", "2e8cec4"];
    const deep = ["1839754", "0942a24", "085ccb4", "1882f14", "4681db4", "173c644"];
    const count = reverse ? 24 : 28;
    const point = (a, r, z) => [sin(a) * r, -cos(a) * r, z];
    function tile(A, B, C) {
      const y = -(A[1] + B[1] + C[1]) / 3;
      const bank = y + rand() * 18 < 28 ? white : y + rand() * 18 < 52 ? blue : deep;
      let color = pick(bank);
      if (rand() < 0.13) color = pick(white);
      if (rand() < 0.035) color = pick(["dd994c5", "ffda825", "c57c3b5"]);
      facet(A, B, C, color);
    }
    const spread = reverse ? 1.05 : 1.64;
    let prev;
    for (let i = 0; i <= count; i++) {
      const a = ((i / count) * 2 - 1) * spread;
      const row = reverse
        ? [
            point(a, 74, 7.6),
            point(a + (rand() - 0.5) * 0.044, 76 + rand() * 2, 8.2 + rand() * 0.96),
            point(a, 79, 7.6),
          ]
        : [
            point(a + 0.05 * (rand() - 0.5), 18 + rand() * 6, 9.75),
            point(a + 0.095 * (rand() - 0.5), 28 + rand() * 8, 10 + rand() * 1.7),
            point(a + 0.14 * (rand() - 0.5), 38 + rand() * 8, 9.65 + rand() * 3.2),
            point(a + 0.095 * (rand() - 0.5), 49 + rand() * 6, 9.7 + rand() * 3.1),
            point(a, 60.36, 9.6),
          ];
      if (prev) {
        for (let j = 0; j < row.length - 1; j++) {
          let A = prev[j],
            B = prev[j + 1],
            C = row[j + 1],
            D = row[j];
          if (rand() < 0.5) {
            tile(A, B, C);
            tile(C, D, A);
          } else {
            tile(A, B, D);
            tile(B, C, D);
          }
        }
        if (!reverse) {
          const u = prev.at(-1),
            v = row.at(-1);
          facet(u, v, [u[0], u[1], 7.42], "10498a4");
          facet(v, [v[0], v[1], 7.42], [u[0], u[1], 7.42], "0939764");
        }
      }
      if (!reverse && (i === 0 || i === count)) {
        for (let j = 0; j < 4; j++) {
          const A = row[j],
            B = row[j + 1],
            tip = [(A[0] + B[0]) * 0.48, 9 + rand() * 13, 9.4];
          if (j === 0) tip[1] *= 0.72;
          tile(A, B, tip);
          facet(A, tip, [A[0], A[1], 7.75], "7dbfe74");
          facet(B, tip, [B[0], B[1], 7.75], "3166974");
        }
      }
      prev = row;
    }
  }
  function cutDiamond(x, y) {
    const p = scale(
      [
        [0, 5.7],
        [4.4, 0.8],
        [0, -5.7],
        [-4.4, 0.8],
      ],
      1,
      y,
      x,
    );
    plate(p, 7.08, 0.71, 0.46, gold);
    peak(
      scale(
        [
          [0, 5],
          [3.95, 0.67],
          [0, -5],
          [-3.95, 0.67],
        ],
        1,
        y,
        x,
      ),
      8.07,
      [x - 0.4, y + 0.24, 10.75],
      ["bdedff4", "1861d24", "62aaf64", "e1fbff4"],
    );
  }
  function finish() {
    const geometry = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    return new T.Mesh(geometry, new T.ShaderMaterial({ ...shader, defines: laurel ? { LAUREL: 1 } : {} }));
  }
  if (laurel) {
    const gold="edbb6b", pale="ffe1a1", amber="ad7637", coal="171a1e0";
    const six=(y,color,z=7)=>{for(let i=0;i<6;i++) disk(1.36,z,.45,.19,color,20,(i-2.5)*7,y)};
    const one=[[-22,24],[2,41],[13,41],[13,-39],[-6,-39],[-6,16],[-22,6]];

    // Brushed gold edge with a recessed graphite field.
    disk(87,-5,10,1.65,amber,144);
    for(let i=0;i<116;i++)radial(88.8,i*PI/58,2.1,.9,-4.45,8.9,gold,.16);
    for(const side of [false,true]){
      back=side;
      ring(87.6,81.4,5,1.65,1.25,gold,144);
      disk(81,4.95,1.2,.5,coal,144);
      ring(78.5,77.75,6.25,.3,.17,amber,144);
      if(!side){
        arc("EVO CUP",65,8,6.3,pale,9.1);
        plate(one,6.3,4.6,1.55,gold);
        // A pair of individually cut laurel branches.
        for(const s of [-1,1]){
          const pt=(r,a)=>[s*r*sin(a),-r*cos(a)];
          const branch=Array.from({length:38},(_,i)=>pt(57,(16+2.95*i)*rad));
          plate([...branch,...Array.from({length:38},(_,i)=>pt(55.9,(16+2.95*(37-i))*rad))],6.25,.6,.15,amber);
          for(let i=0;i<7;i++){
            const a=(23+15*i)*rad;
            for(const dir of [-1,1]){
              const p=[pt(56.6,a),pt(56.6+dir*6.8,a+.086),pt(56.6+dir*10,a+.248),pt(56.6+dir*2,a+.15)];
              plate(p,6.45,.85,.2,gold);
              peak(p,7.48,[...pt(56.6+dir*4.5,a+.128),8.9],dir===1?[amber,pale,gold,amber]:[gold,gold,amber,pale]);
            }
          }
        }
        six(-61,pale,6.2);
      }else{
        arc("REGULAR SERIES",66,6.65,6.25,gold,7.6);
        arc("CHAMPION",65,8.2,6.25,pale,10,true);
        logo(54,3,6.25,2.3,.85,gold,pale);
        six(-40,gold,6.25);
      }
    }
    return finish();
  }
  // 正面从齿边依次叠加麦穗、碎晶、星芒及 EVO 标记。
  disk(91, -5, 10, 1.55, copper, 144);
  for (let i = 0; i < 136; i++) radial(92.45, (i * PI) / 68, 1.76, 1, -4.55, 9.1, gold, 0.26);
  ring(91, 85.5, 5.6, 2, 1.25, gold, 144);
  disk(85, 5.5, 1.2, 0.58, brown, 144);
  ring(83.6, 82.45, 6.7, 0.5, 0.28, copper, 144);
  ring(65, 62, 6.6, 1.75, 0.7, gold);
  disk(60.6, 6.6, 1, 0.34, bronze);
  for (let i = 0; i < 80; i++) {
    const a = (PI * i) / 40;
    const pt = (r, t) => [sin(t) * r, cos(t) * r];
    let p = [pt(19, a), pt(60.1, a - 0.034), pt(60.1, a + 0.034)];
    peak(p, 7.7, [...pt(58, a), i % 2 ? 8.4 : 9.4], [copper, bronze, bronze]);
  }
  crystalBed();
  arc("EVO CUP", 74, 9.3, 7.05, warm, 8.95);
  arc("METAL CUP", 74, 7.6, 7.05, warm, 7.65, true);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 9; i++) {
      const a = s * (49 + i * 10) * rad;
      for (const m of [-1, 1]) {
        const p = [
          [0, 6],
          [m * 4, 2],
          [m * 5, -5],
          [m * 2, -3],
        ];
        const mp = (x, y) => [(74 + x) * sin(a) + s * y * cos(a), (74 + x) * cos(a) - s * y * sin(a)];
        const leaf = p.map((v) => mp(...v));
        plate(leaf, 7, 0.72, 0.28, gold);
        peak(leaf, 8, [...mp(2.6 * m, 0), 9.32], [warm, gold, copper, gold]);
      }
    }
    for (let a of [36, 139]) {
      if (a === 139) {
        cutDiamond(s * 74 * sin(a * rad), 74 * cos(a * rad));
        continue;
      }
      const p = scale(star(4.1, 2.1), 1, 74 * cos(a * rad), s * 74 * sin(a * rad));
      plate(p, 7, 0.86, 0.14, warm);
    }
  }
  for (let i = 0; i < 90; i++)
    disk(1.08, 8.5, 0.2, 0.27, warm, 8, 88.12 * sin((i * PI) / 45), 88.12 * cos((i * PI) / 45));
  const S = star(54, 26.8);
  plate(S, 8.2, 2.4, 2.55, brown);
  plate(S, 11.8, 2.83, 1.66, warm);
  peak(S, 16, [0, 0, 28.6], [gold, warm, copper, gold, bronze, gold, copper, warm, copper, warm]);
  disk(21.5, 21, 6.5, 1.1, copper, 48);
  disk(19, 27.6, 1, 0.44, brown, 48);
  ring(18.4, 17.76, 28.6, 0.4, 0.22, gold, 48);
  logo(19.8, 0, 29, 1, 0.46, warm, gold);
  back = true;
  disk(88.9, 5.6, 1.4, 0.6, brown, 144);
  ring(91, 86, 6, 1.4, 1.1, gold, 144);
  for (let i = 0; i < 90; i++) radial(81.9, (i * PI) / 45, 1.7, 4.6, 7, 1, copper);
  crystalBed(true);
  arc("EVO CUP", 67.8, 9, 7.3, gold, 10);
  arc("METAL SERIES", 67.8, 7, 7.3, gold, 8.5, true);
  for (let s of [-1, 1])
    for (let i = -2; i <= 2; i++) {
      const a = i * 0.244;
      plate(scale(star(4.3, 2.1), 1, 68 * sin(a), s * 68 * cos(a)), 7, 0.84, 0.1, gold);
    }
  ring(55, 53.9, 7.2, 0.8, 0.37, copper);
  logo(51, 5, 7, 1.86, 0.93, warm, copper);
  bar(0, -30, 49, 1, 7, 0.8, copper);
  word("M E T A L", 5, -39, 7.1, warm);
  return finish();
}

export function createAstraRenderer(canvas, laurel = false) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(27, 1, 1, 3000);
  const model = buildMedal(laurel);
  scene.add(model);
  return {
    draw(yaw, tilt) {
      const size = Math.round(
        Math.min(1600, canvas.clientWidth * Math.min(2.25, window.devicePixelRatio + 0.3)),
      );
      if (!size) return;
      if (canvas.width !== size) renderer.setSize(size, size, false);
      camera.position.z = (laurel ? 105 : 103) / Math.tan(13.5 * rad) + 9;
      model.rotation.set(tilt * rad, yaw * rad, 0, "XYZ");
      renderer.render(scene, camera);
    },
    dispose() {
      model.geometry.dispose();
      model.material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
