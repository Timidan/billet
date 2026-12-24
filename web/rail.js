// One sheet per percent of the sales target, matching the bar below. The
// surface is whatever the pointer moves over, a slider or the drawing itself.
export function createRail(canvas, surface) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let current, start = 0, frame, focus = 0, hover = false, lift = 0;
  let width, height;
  const ink = ['#53514b', '#151513', '#383733', '#131311'];
  const red = ['#ff7749', '#d13d14', '#fd5926', '#b8330e'];

  // Use the same diagonal marking on the reserve, the bar and the key.
  const tile = document.createElement('canvas');
  tile.width = tile.height = 9;
  const hatch = tile.getContext('2d');
  hatch.fillStyle = '#eae7de';
  hatch.fillRect(0, 0, 9, 9);
  hatch.strokeStyle = '#54524d';
  hatch.lineWidth = 1.6;
  for (const x of [-4.5, 0, 4.5, 9]) {
    hatch.moveTo(x, 9);
    hatch.lineTo(x + 4.5, 0);
  }
  hatch.stroke();
  const reserve = ctx.createPattern(tile, 'repeat');

  function draw(now) {
    frame = 0;
    if (!width || !height || !current) return;
    const progress = reduced.matches ? 1 : Math.min(1, (now - start) / 760);
    lift += ((hover && !reduced.matches ? 1 : 0) - lift) * .2;
    if (lift < .002 || reduced.matches) lift = 0;
    if (lift > .998) lift = 1;
    ctx.clearRect(0, 0, width, height);
    const pitch = width / 100;
    const baseline = height * .94;
    const line = Math.min(1.55, pitch * .18);
    const { publisher, held, paid } = current;
    // Adjacent leaves share an edge, even when the fan bends.
    function edge(i) {
      const a = i * Math.PI / 50;
      return (i + 4.3 * Math.sin(a) + 1.1 * Math.sin(a * 2)) * pitch;
    }
    for (let i = 0; i < 100; i++) {
      const t = i / 99;
      const phase = Math.min(1, Math.max(0, (progress - (1 - t) * .6) / .4));
      const wave = Math.sin(phase * Math.PI);
      const local = lift * Math.exp(-Math.pow((t - focus) * 11, 2));
      const angle = t * Math.PI * 2;
      const x = i * pitch;
      const lean = (wave + local) * Math.sin(angle * 2) * 2 * pitch;
      const top = height * (.10 + .22 * Math.sin(angle + .6) ** 2 + wave * .2 - local * .08);
      const bottom = baseline - height * (.09 * Math.sin(angle - .8) ** 2 + .12 * wave + .04 * local);
      const cut = Math.min(pitch * .56, height * .045);
      const left = edge(i) + lean;
      const right = edge(i + 1) + lean;
      // Split a sheet at the exact amount when payouts aren't multiples of 10.
      function portion(from, to, colors) {
        const a = Math.max(0, from - i), b = Math.min(1, to - i);
        if (b <= a) return;
        const baseX = u => x + line / 2 + u * (pitch - line);
        const tipX = u => left + line / 2 + u * (right - left - line);
        ctx.beginPath();
        ctx.moveTo(baseX(a), bottom - cut * a);
        ctx.lineTo(tipX(a), top + cut * (1 - a));
        ctx.lineTo(tipX(b), top + cut * (1 - b));
        ctx.lineTo(baseX(b), bottom - cut * b);
        ctx.closePath();
        if (!colors) {
          ctx.lineWidth = line;
          ctx.strokeStyle = i === 99 ? '#bc3919' : '#c1bdb2';
          ctx.stroke();
          return;
        }
        if (colors === reserve) ctx.fillStyle = reserve;
        else {
          const face = ctx.createLinearGradient(left, top, x + pitch, bottom);
          face.addColorStop(0, colors[0]);
          face.addColorStop(.32 + .23 * Math.cos(angle), colors[1]);
          face.addColorStop(.72 + .15 * Math.cos(angle), colors[2]);
          face.addColorStop(1, colors[3]);
          ctx.fillStyle = face;
        }
        ctx.fill();
      }
      portion(0, publisher, ink);
      portion(publisher, held, reserve);
      portion(held, paid, red);
      portion(paid, 100, null);
      if (i >= paid) continue;
      // Leave a fine edge where two tilted faces would otherwise overlap.
      ctx.beginPath();
      ctx.moveTo(x + line / 2, bottom);
      ctx.lineTo(left + line / 2, top + cut);
      ctx.lineWidth = line * .82;
      ctx.strokeStyle = '#f7f5ef';
      ctx.stroke();
    }
    if (progress < 1 || (lift > 0 && lift < 1)) request();
  }

  function request() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  surface.onpointermove = event => {
    if (event.pointerType === 'touch' || reduced.matches) return;
    hover = true;
    focus = event.offsetX / width;
    request();
  };
  surface.onpointerleave = () => { hover = false; request(); };
  new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const scale = Math.min(2.5, window.devicePixelRatio || 1);
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    request();
  }).observe(canvas);

  return (total, publisher, held, step, goal) => {
    if (step !== current?.step) start = current ? performance.now() : -1000;
    current = {step, publisher:publisher * 100 / goal, held:(publisher + held) * 100 / goal, paid:total * 100 / goal};
    request();
  };
}
