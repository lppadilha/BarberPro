const axisMoney = new Intl.NumberFormat('pt-BR',{
  style:'currency',currency:'BRL',notation:'compact',maximumFractionDigits:1,
});

export function revenueChart(points,granularity,money) {
  const label = index => {
    const key = points[index].key;
    if (granularity === 'hour') return key + 'h';
    if (granularity === 'year') return key;
    if (granularity === 'month') return key.slice(5,7) + '/' + key.slice(0,4);
    return key.slice(8) + '/' + key.slice(5,7);
  };
  const panel = document.createElement('revenue-chart');
  if (!points.some(point => point.total > 0)) {
    const message = document.createElement('p');
    message.className = 'chart-empty';
    message.textContent = 'Nenhum valor recebido neste período.';
    panel.append(message);
    return panel;
  }
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label','Gráfico de faturamento. Use as setas para consultar cada valor.');
  const detail = document.createElement('p');
  detail.className = 'chart-detail';
  detail.setAttribute('aria-live','polite');
  panel.append(canvas,detail);

  const ctx = canvas.getContext('2d');
  const peak = Math.max(...points.map(point => point.total));
  const magnitude = 10 ** Math.max(0,Math.floor(Math.log10(peak / 4)));
  const step = Math.ceil(peak / (4 * magnitude)) * magnitude;
  const ceiling = step * 4;
  let selected = points.findIndex(point => point.total === peak);
  let chartLeft = 0;
  let chartWidth = 0;

  function draw() {
    const {width,height} = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    const top = 16;
    const bottom = height - 30;
    const right = width - 17;
    const palette = getComputedStyle(panel);
    const color = name => palette.getPropertyValue(name).trim();
    const axis = color('--muted');
    const grid = color('--line');
    const traceColor = color('--primary');
    ctx.font = '12px "DM Sans", system-ui, sans-serif';
    const ticks = Array.from({length:5},(_,index) => axisMoney.format(index * step / 100));
    chartLeft = Math.ceil(Math.max(...ticks.map(tick => ctx.measureText(tick).width))) + 13;
    chartWidth = right - chartLeft;
    const x = index => chartLeft + chartWidth * index / (points.length - 1);
    const y = total => bottom - (bottom - top) * total / ceiling;

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ticks.forEach((tick,index) => {
      const row = y(index * step);
      ctx.fillStyle = axis;
      ctx.fillText(tick,chartLeft - 9,row);
      ctx.strokeStyle = grid;
      ctx.beginPath();
      ctx.moveTo(chartLeft,row);
      ctx.lineTo(right,row);
      ctx.stroke();
    });

    const intervals = Math.max(2,Math.min(7,Math.floor(chartWidth / 54)));
    ctx.textAlign = 'center';
    for (let tick = 0; tick <= intervals; tick++) {
      const index = Math.round(tick * (points.length - 1) / intervals);
      ctx.fillText(label(index),x(index),height - 11);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(chartLeft - 7,top - 7,chartWidth + 14,bottom - top + 14);
    ctx.clip();
    const trace = () => points.forEach((point,index) =>
      index ? ctx.lineTo(x(index),y(point.total)) : ctx.moveTo(x(index),y(point.total)));
    const fill = ctx.createLinearGradient(0,top,0,bottom);
    fill.addColorStop(0,color('--accent'));
    fill.addColorStop(1,color('--subtle'));
    ctx.beginPath();
    trace();
    ctx.lineTo(right,bottom);
    ctx.lineTo(chartLeft,bottom);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.beginPath();
    trace();
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    const selectedX = x(selected);
    const selectedY = y(points[selected].total);
    ctx.beginPath();
    ctx.moveTo(selectedX,top);
    ctx.lineTo(selectedX,bottom);
    ctx.setLineDash([4,4]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(selectedX,selectedY,5,0,Math.PI * 2);
    ctx.fillStyle = traceColor;
    ctx.fill();
    ctx.strokeStyle = color('--surface');
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  function choose(index) {
    const next = Math.max(0,Math.min(points.length - 1,index));
    if (next === selected && detail.textContent) return;
    selected = next;
    detail.textContent = label(selected) + ' · ' + money(points[selected].total);
    draw();
  }
  function chooseAt(event) {
    if (chartWidth <= 0) return;
    const x = event.clientX - canvas.getBoundingClientRect().left;
    choose(Math.round((x - chartLeft) * (points.length - 1) / chartWidth));
  }
  canvas.addEventListener('pointermove',event => {
    if (event.pointerType === 'mouse') chooseAt(event);
  });
  canvas.addEventListener('click',chooseAt);
  canvas.addEventListener('keydown',event => {
    const targets = {ArrowLeft:selected - 1,ArrowRight:selected + 1,Home:0,End:points.length - 1};
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    choose(targets[event.key]);
  });
  choose(selected);
  panel.watch(canvas,draw);
  return panel;
}

customElements.define('revenue-chart',class extends HTMLElement {
  watch(canvas,draw) {
    this.canvas = canvas;
    this.observer = new ResizeObserver(draw);
    this.themeObserver = new MutationObserver(draw);
  }

  connectedCallback() {
    if (!this.canvas) return;
    this.observer.observe(this.canvas);
    this.themeObserver.observe(document.documentElement,{attributeFilter:['data-theme']});
  }

  disconnectedCallback() {
    this.observer?.disconnect();
    this.themeObserver?.disconnect();
  }
});


