const TeamImage = (() => {
  const dialog = document.getElementById('team');
  const canvas = document.getElementById('poster');
  const ctx = canvas.getContext('2d');
  canvas.setAttribute('role', 'img');
  let palette, fonts, mono;
  let frozen;
  function rect(x, y, w, h, color, r = 0) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  function oval(x, y, rx, ry, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    ctx.fill();
  }
  function type(text, x, y, size, color, weight = '500', family = fonts) {
    ctx.fillStyle = color;
    ctx.font = weight + ' ' + size + 'px ' + family;
    ctx.fillText(text, x, y);
  }
  function wrapped(text, width, size, weight = '500') {
    ctx.font = weight + ' ' + size + 'px ' + fonts;
    const lines = [];
    let line = '';
    for (const c of String(text).trim()) {
      const closing = /[，。！？、：；）》」”]/.test(c);
      if (c === '\n' || (line && ctx.measureText(line + c).width > width + (closing ? size : 0))) {
        lines.push(line);
        line = '';
      }
      if (c !== '\n')
        line += c;
    }
    if (line)
      lines.push(line);
    return lines;
  }
  function desk(x, y, style, waiting) {
    const p = palette;
    const shirt = [p.dim, p.good, p.muted][style % 3];
    const face = [p.ink, p.muted, p.accent][(style >>> 3) % 3];
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(.77, .77);
    rect(0, 0, 152, 104, p.raised, 3);
    rect(9, 15, 23, 19, p.line, 1);
    rect(12, 18, 17, 13, p.surface, 1);
    rect(23, 76, 52, 12, shirt, 5);
    rect(24, 55, 42, 31, shirt, 11);
    oval(46, 39, 15, 18, face);
    oval(40, 31, 15, 9, p.line);
    if (style % 2 === 0)
      oval(32, 42, 6, 12, p.line);
    else
      rect(31, 30, 8, 15, p.line, 3);
    oval(55, 40, 1.7, 2, p.bg);
    if ((style >>> 6) % 3 === 0) {
      ctx.strokeStyle = p.bg;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(48, 36, 11, 8);
    }
    if ((style >>> 8) % 3 === 1) oval(28, 32, 7, 7, p.line);
    rect(55, 65, 26, 7, face, 4);
    if (waiting) {
      ctx.strokeStyle = shirt;
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(33, 62);
      ctx.lineTo(21, 54);
      ctx.lineTo(18, 40);
      ctx.stroke();
      oval(17, 36, 4, 6, face);
    }
    rect(78, 40, 42, 28, p.muted, 3);
    rect(81, 43, 36, 21, p.bg, 2);
    rect(85, 49, 22, 2, p.good);
    rect(85, 54, 15, 2, p.dim);
    rect(96, 68, 5, 8, p.muted);
    rect(89, 75, 20, 3, p.muted);
    rect(19, 79, 119, 4, p.dim, 2);
    rect(27, 83, 4, 14, p.dim);
    rect(125, 83, 4, 14, p.dim);
    rect(123, 68, 8, 10, p.muted, 1);
    oval(126, 64, 3, 6, p.good);
    ctx.restore();
  }
  function draw() {
    const rows = frozen.rows.filter(r => r.chosen);
    const width = 720, pad = 24, textX = 166, right = width - pad - 14;
    const p = palette;
    const layout = rows.map(r => {
      ctx.font = '600 19px ' + fonts;
      const badgeWidth = Math.ceil(ctx.measureText(r.state).width) + 16;
      const names = wrapped(r.role || '团队成员', right - textX - badgeWidth - 15, 28, '700');
      const actions = wrapped(r.action || '当前动作待填写', right - textX - 5, 26);
      const results = wrapped(r.result ? '成果 · ' + r.result : '', right - textX - 5, 21);
      const h = Math.max(130, 42 + names.length * 35 + actions.length * 34 + results.length * 28);
      return { r, names, actions, results, badgeWidth, h };
    });
    const title = document.getElementById('publicTitle').value.trim() || '团队工作图';
    const heading = wrapped(title, width - pad * 2 - 20, 40, '700');
    const first = 108 + heading.length * 52;
    const handoffs = frozen.showLinks ? frozen.links.filter(l => frozen.rows[l.from].chosen && frozen.rows[l.to].chosen)
      .flatMap(l => wrapped('任务派发 · ' + (frozen.rows[l.from].role || '团队成员') + ' → ' + (frozen.rows[l.to].role || '团队成员'), width - pad * 2 - 18, 19)) : [];
    const height = first + layout.reduce((n, row) => n + row.h + 10, 0) + handoffs.length * 28 + 20;
    const scale = Math.min(2, 16000 / height, Math.sqrt(16_000_000 / (width * height)));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.scale(scale, scale);
    rect(0, 0, width, height, p.bg);
    ctx.save();
    ctx.translate(pad, 19);
    ctx.strokeStyle = p.accent;
    ctx.lineWidth = 2;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(new Path2D('M3 21V5l9 5h11l9-5v16l-6 5H10zM10 15l3 2-3 2m10 0h5'));
    ctx.restore();
    type('ShiftKat', pad + 44, 43, 24, p.ink, '650', mono);
    ctx.textAlign = 'right';
    type(frozen.demo ? '演示回放 · 团队工作图' : '团队工作图', width - pad, 40, 19, p.muted);
    ctx.textAlign = 'left';
    heading.forEach((line, i) => type(line, pad, 99 + i * 52, 40, p.ink, '700'));
    type(frozen.time + '  ·  ' + rows.length + ' 个工位', pad, first - 17, 19, p.muted, '500', mono);
    let y = first;
    layout.forEach(({ r, names, actions, results, badgeWidth, h }) => {
      const stateClass = r.stateClass ?? ({ '等你决定': 'ask', '任务已停': 'stopped', '等你验收': 'review', '运行中': '', '继续推进': '' }[r.state] ?? 'unknown');
      const tone = ({ ask: p.accent, stopped: p.danger, review: p.good, '': p.good })[stateClass] || p.muted;
      rect(pad, y, width - pad * 2, h, p.line, 4);
      rect(pad + 1, y + 1, width - pad * 2 - 2, h - 2, p.surface, 3);
      desk(pad + 12, y + (h - 80) / 2, r.style, stateClass === 'ask');
      names.forEach((line, i) => type(line, textX, y + 38 + i * 35, 28, p.ink, '700'));
      const badgeX = right - badgeWidth;
      rect(badgeX, y + 14, badgeWidth, 31, p.raised, 3);
      type(r.state, badgeX + 8, y + 36, 19, tone, '600');
      let ty = y + 44 + names.length * 35;
      actions.forEach(line => { type(line, textX, ty, 26, p.ink); ty += 34; });
      results.forEach(line => { type(line, textX, ty, 21, p.muted); ty += 28; });
      y += h + 10;
    });
    handoffs.forEach(line => { type(line, pad, y + 19, 19, p.muted); y += 28; });
    canvas.setAttribute('aria-label', [title, ...rows.map(r => [r.role, r.state, r.action, r.result].filter(Boolean).join('，'))].join('。'));
    document.getElementById('saveImage').disabled = !rows.length;
    document.getElementById('shareStatus').textContent = rows.length ? '已选 ' + rows.length + ' 个工位 · 本机生成' : '请选择要出现在图片中的工位';
  }
  function field(parent, label, key, row, max) {
    const el = document.createElement('label');
    el.textContent = label;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = row[key];
    input.maxLength = max;
    input.addEventListener('input', () => { row[key] = input.value; draw(); });
    el.append(input);
    parent.append(el);
  }
  function open(data, privatePickerLabels) {
    const theme = getComputedStyle(document.documentElement);
    const colors = ['bg', 'surface', 'raised', 'line', 'ink', 'muted', 'dim', 'accent', 'good', 'danger'];
    palette = Object.fromEntries(colors.map(name => [name, theme.getPropertyValue('--' + name).trim()]));
    fonts = theme.getPropertyValue('--font-sans').trim();
    mono = theme.getPropertyValue('--font-mono').trim();
    frozen = { ...data, showLinks: true, rows: data.rows.map(r => ({ ...r })) };
    document.getElementById('publicTitle').value = data.title;
    const list = document.getElementById('shareRows');
    list.replaceChildren();
    frozen.rows.forEach((row, i) => {
      const box = document.createElement('fieldset');
      const legend = document.createElement('legend');
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = row.chosen;
      check.onchange = () => { row.chosen = check.checked; draw(); };
      label.append(check, document.createTextNode(privatePickerLabels[i]));
      legend.append(label);
      box.append(legend);
      field(box, '公开角色', 'role', row, 32);
      field(box, '当前动作', 'action', row, 100);
      field(box, '成果（选填）', 'result', row, 90);
      list.append(box);
    });
    const previous = document.getElementById('publicLinks');
    if (previous)
      previous.remove();
    if (data.links.length) {
      const label = document.createElement('label');
      label.id = 'publicLinks';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = true;
      toggle.onchange = () => { frozen.showLinks = toggle.checked; draw(); };
      label.append(toggle, '显示所选工位之间已记录的派发');
      list.after(label);
    }
    document.getElementById('publicTitle').oninput = draw;
    draw();
    dialog.showModal();
  }
  document.getElementById('saveImage').onclick = () => {
    if (!frozen?.rows.some(r => r.chosen))
      return;
    canvas.toBlob(blob => {
      if (!blob) {
        document.getElementById('shareStatus').textContent = '生成失败，请减少所选工位后重试';
        return;
      }
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = 'ShiftKat-团队工作图.png';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      document.getElementById('shareStatus').textContent = '已生成 PNG，可从浏览器下载中打开';
    }, 'image/png');
  };
  dialog.addEventListener('close', () => { frozen = undefined; document.getElementById('shareRows').replaceChildren(); canvas.width = 1; canvas.height = 1; canvas.setAttribute('aria-label', '团队工作图预览'); });
  return { open };
})();
