// ─── Theme ───
function initTheme() {
  const saved = localStorage.getItem('examprep-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  updateThemeLabel(saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('examprep-theme', next);
  updateThemeLabel(next);
  // Redraw canvas-based charts so they pick up new CSS variable colors
  setTimeout(() => {
    if (typeof drawScoreChart === 'function') drawScoreChart();
    if (typeof drawSectionAccuracyChart === 'function') drawSectionAccuracyChart();
    if (typeof renderMockProgress === 'function') renderMockProgress();
    if (typeof updateDayTimeline === 'function') updateDayTimeline();
  }, 50);
}

function updateThemeLabel(theme) {
  const el = document.getElementById('themeIcon');
  if (el) el.textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode';
}

// ─── Data ───
let deleteTargetId = null;
let batchEditTargetId = null;
let archiveTargetId = null;
let archiveMode = 'archive'; // 'archive' or 'unarchive'
let isProcessing = false;
let archivedSuggestions = [];
let selectedSuggestion = null;
let archivesVisible = false;
const expandedYears = new Set();
let activeDeckExams = [];
let activeDeckIndex = 0;
let prevDeckIndex = 0;
let pendingEmergeGoalId = null;
let tunnelTravelTarget = 0;
let tunnelTravelCurrent = 0;
let wheelCooldownUntil = 0;
let filmSpoolAngle = 0;
let filmSprocketOffset = 0;
let filmAutoReplayTimer = null;
let filmAutoReplayRaf = null;
let filmAutoReplayDir = 1;
let deckFlightTimers = [];

function initTunnelCanvas() {
  const canvas = document.getElementById('tunnelCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  let w = 0;
  let h = 0;

  // Pre-generate an offscreen silver-halide film grain tile for zero-lag vintage texture
  const grainSize = 160;
  const grainCanvas = document.createElement('canvas');
  grainCanvas.width = grainSize;
  grainCanvas.height = grainSize;
  const grainCtx = grainCanvas.getContext('2d');
  const grainImg = grainCtx.createImageData(grainSize, grainSize);
  for (let i = 0; i < grainImg.data.length; i += 4) {
    const v = Math.floor(Math.random() * 255);
    grainImg.data[i] = v;
    grainImg.data[i + 1] = v;
    grainImg.data[i + 2] = v;
    grainImg.data[i + 3] = Math.random() < 0.35 ? 28 : 10;
  }
  grainCtx.putImageData(grainImg, 0, 0);
  let grainPattern = null;

  function resize() {
    const cw = canvas.clientWidth || window.innerWidth;
    const ch = canvas.clientHeight || window.innerHeight;
    w = canvas.width = Math.max(1, Math.round(cw));
    h = canvas.height = Math.max(1, Math.round(ch));
    grainPattern = ctx.createPattern(grainCanvas, 'repeat');
  }
  resize();
  if (typeof ResizeObserver !== 'undefined') {
    const canvasObs = new ResizeObserver(() => resize());
    canvasObs.observe(canvas);
  }
  window.addEventListener('resize', () => {
    resize();
    if (typeof updateRibbonSpacers === 'function') updateRibbonSpacers();
    if (typeof updateFilmRollFocus === 'function') updateFilmRollFocus();
  });

  // Persistent vintage film artifacts (black dust specks, cue dots, hairline scratches, analog waves)
  const blackDots = Array.from({ length: 26 }, () => ({
    x: Math.random(),
    y: Math.random(),
    r: 1 + Math.random() * 3.8,
    life: Math.random() * 220,
    maxLife: 90 + Math.random() * 240,
    isRing: Math.random() < 0.16,
    isPale: Math.random() < 0.14
  }));

  const hairlineScratches = Array.from({ length: 4 }, (_, i) => ({
    x: 0.14 + Math.random() * 0.72,
    drift: (Math.random() - 0.5) * 0.00018,
    phase: i * 1.9 + Math.random() * 3,
    alpha: 0.05 + Math.random() * 0.08,
    activeUntil: 0
  }));

  // Fixed, completely stable vanishing point (never moves with cursor)
  function project(wx, wz, camH, horizonY, fov) {
    if (wz <= 0.18) return null;
    const scale = fov / wz;
    return {
      x: w * 0.5 + wx * scale,
      y: horizonY + camH * scale,
      scale
    };
  }

  function renderTunnelFrame(ts) {
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw && ch && (w !== Math.round(cw) || h !== Math.round(ch))) {
      resize();
    }
    ctx.clearRect(0, 0, w, h);

    tunnelTravelTarget += 0.0022;
    tunnelTravelCurrent += (tunnelTravelTarget - tunnelTravelCurrent) * 0.085;

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const horizonY = h * 0.43;
    const camH = 1.62;
    const fov = Math.min(w, h) * 0.56;

    // Subtle 18fps projector gate luminance breathing
    const filmTick = Math.floor(ts / 55);
    const flicker = 0.96 + 0.04 * Math.sin(filmTick * 1.7 + Math.cos(filmTick * 0.43));

    // 0. Ancient B&W Projector Screen Backdrop
    const bgGrad = ctx.createRadialGradient(
      w * 0.5, horizonY, Math.min(w, h) * 0.02,
      w * 0.5, horizonY, Math.max(w, h) * 0.78
    );
    if (isLight) {
      bgGrad.addColorStop(0, `rgba(243, 239, 229, ${flicker})`);
      bgGrad.addColorStop(0.45, `rgba(222, 215, 200, ${flicker})`);
      bgGrad.addColorStop(1, 'rgba(182, 174, 158, 1)');
    } else {
      bgGrad.addColorStop(0, `rgba(54, 54, 56, ${flicker})`);
      bgGrad.addColorStop(0.32, `rgba(27, 27, 29, ${flicker})`);
      bgGrad.addColorStop(0.7, 'rgba(12, 12, 13, 1)');
      bgGrad.addColorStop(1, 'rgba(5, 5, 6, 1)');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 1. Vintage Film-Leader Concentric Rings & Crosshairs stably centered in the tunnel
    const ringColor = isLight ? '38, 34, 28' : '228, 226, 218';
    const baseRingR = Math.min(w, h) * 0.14;
    ctx.save();
    ctx.strokeStyle = `rgba(${ringColor}, ${isLight ? 0.09 : 0.075})`;
    ctx.lineWidth = 1;
    [0.55, 1.0, 1.55, 2.2].forEach((mult, idx) => {
      ctx.beginPath();
      ctx.arc(w * 0.5, horizonY, baseRingR * mult, 0, Math.PI * 2);
      if (idx % 2 === 1) ctx.setLineDash([5, 7]);
      else ctx.setLineDash([]);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    // Subtle leader crosshair lines
    ctx.strokeStyle = `rgba(${ringColor}, ${isLight ? 0.06 : 0.045})`;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - baseRingR * 2.4, horizonY);
    ctx.lineTo(w * 0.5 + baseRingR * 2.4, horizonY);
    ctx.moveTo(w * 0.5, horizonY - baseRingR * 1.8);
    ctx.lineTo(w * 0.5, horizonY + baseRingR * 1.8);
    ctx.stroke();
    ctx.restore();

    // 2. Stable Monochrome Perspective Cinema Corridor (floor + ceiling rails)
    const zMin = 1.15;
    const zMax = 14.5;
    const gridRgb = isLight ? [52, 46, 38] : [210, 208, 200];

    ctx.lineWidth = 1;
    for (let gx = -11.25; gx <= 11.25; gx += 1.25) {
      const p1 = project(gx, zMin, camH, horizonY, fov);
      const p2 = project(gx, zMax, camH, horizonY, fov);
      if (!p1 || !p2) continue;
      const distFade = Math.max(0.02, 1 - Math.abs(gx) / 12.5);
      const lineGrad = ctx.createLinearGradient(p1.x, p1.y, p2.x, p2.y);
      lineGrad.addColorStop(0, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, ${0.15 * distFade})`);
      lineGrad.addColorStop(0.65, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, ${0.06 * distFade})`);
      lineGrad.addColorStop(1, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, 0)`);
      ctx.strokeStyle = lineGrad;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    const rowStep = 1.08;
    const zOffset = ((tunnelTravelCurrent % rowStep) + rowStep) % rowStep;
    for (let gz = 1.3 + (rowStep - zOffset); gz <= zMax; gz += rowStep) {
      const pL = project(-12, gz, camH, horizonY, fov);
      const pR = project(12, gz, camH, horizonY, fov);
      if (!pL || !pR) continue;
      const alpha = Math.max(0, 0.12 * (1 - (gz - 1.2) / (zMax - 1)));
      const hGrad = ctx.createLinearGradient(pL.x, pL.y, pR.x, pR.y);
      hGrad.addColorStop(0, 'rgba(0,0,0,0)');
      hGrad.addColorStop(0.28, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, ${alpha})`);
      hGrad.addColorStop(0.5, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, ${alpha * 1.3})`);
      hGrad.addColorStop(0.72, `rgba(${gridRgb[0]}, ${gridRgb[1]}, ${gridRgb[2]}, ${alpha})`);
      hGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.strokeStyle = hGrad;
      ctx.beginPath();
      ctx.moveTo(pL.x, pL.y);
      ctx.lineTo(pR.x, pR.y);
      ctx.stroke();
    }

    // 3. Monochrome Celluloid Film-Gate Frames along tunnel walls (replacing neon light sabers)
    const gateSpacing = 1.35;
    const gOffset = ((tunnelTravelCurrent % gateSpacing) + gateSpacing) % gateSpacing;
    const tunnelHalfWidth = 2.85;
    const gates = [];

    for (let baseZ = 1.55 + (gateSpacing - gOffset); baseZ <= 13.0; baseZ += gateSpacing) {
      const depthNorm = Math.min(1, Math.max(0, (baseZ - 1.5) / 11.5));
      [-tunnelHalfWidth, tunnelHalfWidth].forEach(sideX => {
        const pt = project(sideX, baseZ, camH, horizonY, fov);
        if (pt) gates.push({ pt, wz: baseZ, depthNorm, side: Math.sign(sideX) });
      });
    }
    gates.sort((a, b) => b.wz - a.wz);

    gates.forEach(({ pt, depthNorm }) => {
      const frameH = Math.max(16, 148 * (pt.scale / 220));
      const frameW = Math.max(5, 18 * (pt.scale / 220));
      const alpha = (1 - depthNorm * 0.72) * (isLight ? 0.32 : 0.38);

      // Floor monochrome reflection
      const refGrad = ctx.createLinearGradient(pt.x, pt.y, pt.x, pt.y + frameH * 0.55);
      refGrad.addColorStop(0, `rgba(${ringColor}, ${alpha * 0.28})`);
      refGrad.addColorStop(1, `rgba(${ringColor}, 0)`);
      ctx.fillStyle = refGrad;
      ctx.fillRect(pt.x - frameW * 0.45, pt.y + 1, frameW * 0.9, frameH * 0.55);

      // Film-strip wall segment with sprocket perforations
      ctx.fillStyle = isLight
        ? `rgba(38, 34, 28, ${alpha * 0.42})`
        : `rgba(18, 18, 20, ${0.72 * (1 - depthNorm * 0.5)})`;
      ctx.strokeStyle = `rgba(${ringColor}, ${alpha * 0.65})`;
      ctx.lineWidth = Math.max(0.6, 1.2 * (1 - depthNorm * 0.5));
      ctx.fillRect(pt.x - frameW * 0.5, pt.y - frameH, frameW, frameH);
      ctx.strokeRect(pt.x - frameW * 0.5, pt.y - frameH, frameW, frameH);

      // Tiny sprocket holes inside the film-strip wall pillar
      const holeCount = 4;
      const holeH = Math.max(1.5, frameH * 0.11);
      const holeW = Math.max(1.5, frameW * 0.42);
      ctx.fillStyle = isLight
        ? `rgba(235, 230, 218, ${alpha * 0.9})`
        : `rgba(220, 218, 210, ${alpha * 0.55})`;
      for (let hi = 0; hi < holeCount; hi++) {
        const hy = pt.y - frameH + (frameH / (holeCount + 1)) * (hi + 1) - holeH * 0.5;
        ctx.fillRect(pt.x - holeW * 0.5, hy, holeW, holeH);
      }
    });

    // 4. Old Black & White Film Intro Waves (drifting analog emulsion ripples & bands)
    ctx.save();
    for (let wi = 0; wi < 4; wi++) {
      const wavePhase = ts * (0.0007 + wi * 0.00028) + wi * 1.8;
      const baseY = ((h * 0.15 + wi * h * 0.22 + ts * (0.022 + wi * 0.008)) % (h + 120)) - 60;
      const amp = 8 + wi * 4.5;
      const freq = 0.0055 + wi * 0.0018;
      const bandThickness = 18 + wi * 12;

      ctx.beginPath();
      for (let x = 0; x <= w; x += 24) {
        const y = baseY + Math.sin(x * freq + wavePhase) * amp + Math.cos(x * freq * 0.45 - wavePhase * 0.7) * (amp * 0.45);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineWidth = bandThickness;
      ctx.strokeStyle = isLight
        ? `rgba(20, 18, 15, ${0.035 + (wi % 2) * 0.015})`
        : (wi % 2 === 0 ? 'rgba(0, 0, 0, 0.22)' : 'rgba(225, 225, 220, 0.032)');
      ctx.stroke();
    }

    // Subtle wavy vertical celluloid hairline scratches
    hairlineScratches.forEach((sc, idx) => {
      sc.x += sc.drift;
      if (sc.x < 0.08) sc.x = 0.92;
      if (sc.x > 0.92) sc.x = 0.08;
      const showGate = Math.sin(ts * 0.0021 + sc.phase * 3.1);
      if (showGate < -0.25) return;

      const baseX = sc.x * w;
      ctx.beginPath();
      for (let y = 0; y <= h; y += 36) {
        const xOff = Math.sin(y * 0.018 + ts * 0.004 + sc.phase) * 3.5;
        if (y === 0) ctx.moveTo(baseX + xOff, y);
        else ctx.lineTo(baseX + xOff, y);
      }
      ctx.lineWidth = idx % 2 === 0 ? 1 : 0.7;
      ctx.strokeStyle = isLight
        ? `rgba(18, 16, 12, ${sc.alpha * 1.4})`
        : (idx % 2 === 0 ? `rgba(10, 10, 10, ${sc.alpha * 2.2})` : `rgba(230, 228, 222, ${sc.alpha})`);
      ctx.stroke();
    });
    ctx.restore();

    // 5. Certain Black Dots, Specks & Archival Cue Marks (appearing & vanishing like old B&W intros)
    ctx.save();
    blackDots.forEach((dot) => {
      dot.life += 16.6;
      if (dot.life >= dot.maxLife) {
        dot.life = 0;
        dot.maxLife = 75 + Math.random() * 230;
        dot.x = 0.06 + Math.random() * 0.88;
        dot.y = 0.06 + Math.random() * 0.88;
        dot.r = 1.1 + Math.random() * 4.2;
        dot.isRing = Math.random() < 0.16;
        dot.isPale = Math.random() < 0.12;
      }
      const progress = dot.life / dot.maxLife;
      const env = Math.sin(progress * Math.PI);
      const dx = dot.x * w + Math.sin(filmTick * 0.9 + dot.x * 20) * 1.5;
      const dy = dot.y * h + Math.cos(filmTick * 0.7 + dot.y * 20) * 1.5;

      if (dot.isRing) {
        ctx.strokeStyle = dot.isPale && !isLight
          ? `rgba(235, 232, 224, ${0.28 * env})`
          : `rgba(5, 5, 5, ${0.52 * env})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(dx, dy, dot.r * 2.1, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = dot.isPale && !isLight
          ? `rgba(235, 232, 224, ${0.26 * env})`
          : `rgba(4, 4, 5, ${0.74 * env})`;
        ctx.beginPath();
        ctx.arc(dx, dy, dot.r, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Classic upper-right reel-change cue dot flashing intermittently
    const cuePulse = (ts * 0.0009) % 4.5;
    if (cuePulse < 0.28) {
      const cueX = w * 0.86;
      const cueY = h * 0.16;
      ctx.fillStyle = isLight ? 'rgba(15, 14, 12, 0.45)' : 'rgba(4, 4, 4, 0.78)';
      ctx.strokeStyle = isLight ? 'rgba(15, 14, 12, 0.35)' : 'rgba(210, 208, 200, 0.32)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cueX, cueY, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // 6. Silver-Halide Film Grain Overlay
    if (grainPattern) {
      ctx.save();
      ctx.globalAlpha = isLight ? 0.16 : 0.22;
      const ox = (filmTick * 37) % grainSize;
      const oy = (filmTick * 53) % grainSize;
      ctx.translate(-ox, -oy);
      ctx.fillStyle = grainPattern;
      ctx.fillRect(ox, oy, w + grainSize, h + grainSize);
      ctx.restore();
    }

    requestAnimationFrame(renderTunnelFrame);
  }

  requestAnimationFrame(renderTunnelFrame);
}

async function loadExams() {
  try {
    const res = await fetch('/api/exams');
    const exams = await res.json();
    renderExams(exams);
  } catch (err) {
    document.getElementById('examGrid').innerHTML = '<p style="color:var(--danger);">Failed to load exams. Is the server running?</p>';
  }
}

function renderExams(exams) {
  const grid = document.getElementById('examGrid');
  const archivesContainer = document.getElementById('archivesContainer');
  const archivesWrap = document.getElementById('archivedExamsWrap');
  
  if (window._mainSortable) window._mainSortable.destroy();
  if (window._archiveSortables) window._archiveSortables.forEach(s => s.destroy());
  window._archiveSortables = [];

  grid.innerHTML = '';
  if (archivesWrap) archivesWrap.innerHTML = '';
  
  const activeExams = [];
  // Group archived by year → baseName → array of exams
  const archivedByYear = {};
  
  exams.forEach(exam => {
    if (exam.isArchived) {
      const year = exam.examYear || new Date().getFullYear().toString();
      const baseName = exam.baseName || exam.name;
      if (!archivedByYear[year]) archivedByYear[year] = {};
      if (!archivedByYear[year][baseName]) archivedByYear[year][baseName] = [];
      archivedByYear[year][baseName].push(exam);
    } else {
      activeExams.push(exam);
    }
  });

  // Sort active exams by custom order
  activeExams.sort((a, b) => {
    const orderA = a.order !== undefined ? a.order : 9999999999999;
    const orderB = b.order !== undefined ? b.order : 9999999999999;
    return orderA - orderB;
  });

  activeDeckExams = activeExams;
  if (pendingEmergeGoalId) {
    const idx = activeDeckExams.findIndex(e => String(e._id) === String(pendingEmergeGoalId));
    if (idx >= 0) activeDeckIndex = idx;
    pendingEmergeGoalId = null;
  } else if (activeDeckIndex >= activeDeckExams.length) {
    activeDeckIndex = Math.max(0, activeDeckExams.length - 1);
  }
  prevDeckIndex = activeDeckIndex;

  if (activeExams.length === 0) {
    grid.style.justifyContent = 'center';
    const addCard = document.createElement('div');
    addCard.className = 'add-exam-card';
    addCard.onclick = openModal;
    addCard.innerHTML = `<div style="font-size:1.5rem; color:var(--accent);">+</div><div style="font-weight: 700;">Add First Goal</div><div style="font-size:0.78rem; color:var(--text-muted);">It will emerge on a fresh 35mm film reel</div>`;
    grid.appendChild(addCard);
  } else {
    grid.style.justifyContent = 'flex-start';
    const leadSpacer = document.createElement('div');
    leadSpacer.className = 'film-strip-spacer film-strip-spacer-lead';
    grid.appendChild(leadSpacer);

    activeExams.forEach((exam, idx) => {
      const card = createExamCard(exam, false, idx);
      grid.appendChild(card);
    });

    const trailSpacer = document.createElement('div');
    trailSpacer.className = 'film-strip-spacer film-strip-spacer-trail';
    grid.appendChild(trailSpacer);

    const syncInitialCenter = () => {
      updateRibbonSpacers();
      scrollToCardIndex(activeDeckIndex, false);
      updateFilmRollFocus();
    };
    syncInitialCenter();
    requestAnimationFrame(syncInitialCenter);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(syncInitialCenter).catch(() => {});
    }
  }

  renderDeckPills();

  // Render archives section
  const years = Object.keys(archivedByYear).sort((a, b) => b.localeCompare(a));
  const hasArchives = years.length > 0;

  // Open dropdowns by default on first load
  if (hasArchives && expandedYears.size === 0 && !window._archivesInitialized) {
    years.forEach(y => expandedYears.add(y));
    window._archivesInitialized = true;
  }

  if (archivesContainer) {
    if (hasArchives) {
      archivesContainer.style.display = '';

      const countStrEl = document.getElementById('archiveCountStr');
      if (countStrEl) {
        const count = exams.filter(e => e.isArchived).length;
        countStrEl.textContent = `(${count})`;
      }

      years.forEach(year => {
        const yearSection = document.createElement('div');
        yearSection.className = 'archive-year-section';

        const isExpanded = expandedYears.has(year);

        const yearHeader = document.createElement('div');
        yearHeader.className = `archive-year-header ${isExpanded ? 'expanded' : ''}`;
        yearHeader.innerHTML = `
          <span class="archive-year-badge">
            <svg class="archive-chevron" viewBox="0 0 24 24" width="14" height="14"><path d="M9 5l7 7-7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
            ${year}
          </span>
          <span class="archive-year-count" style="font-size: 0.85rem; color: var(--text-muted);">${Object.values(archivedByYear[year]).flat().length} exams</span>`;
        yearHeader.onclick = () => toggleYear(year);
        yearSection.appendChild(yearHeader);

        const yearContent = document.createElement('div');
        yearContent.className = `archive-year-content ${isExpanded ? 'expanded' : ''}`;

        const baseNames = Object.keys(archivedByYear[year]).sort();
        baseNames.forEach(baseName => {
          const group = archivedByYear[year][baseName];

          // Sub-header for base name if multiple names exist
          if (baseNames.length > 1 || group.length > 1) {
            const nameHeader = document.createElement('div');
            nameHeader.className = 'archive-name-header';
            nameHeader.textContent = baseName;
            yearContent.appendChild(nameHeader);
          }

          const batchGrid = document.createElement('div');
          batchGrid.className = 'exam-grid';
          
          // Sort archives by manual order, fallback to batch label
          group.sort((a, b) => {
            if (a.order !== undefined && b.order !== undefined && a.order !== b.order) {
              return a.order - b.order;
            }
            const aNum = parseInt((a.batchLabel || '').replace(/\D/g, '')) || 0;
            const bNum = parseInt((b.batchLabel || '').replace(/\D/g, '')) || 0;
            return aNum - bNum;
          });

          group.forEach(exam => {
            batchGrid.appendChild(createExamCard(exam, true));
          });
          yearContent.appendChild(batchGrid);
          if (typeof Sortable !== 'undefined') {
            window._archiveSortables = window._archiveSortables || [];
            window._archiveSortables.push(new Sortable(batchGrid, {
              animation: 150,
              draggable: '.exam-card',
              onEnd: function() { saveExamOrder(batchGrid); }
            }));
          }
        });

        yearSection.appendChild(yearContent);
        archivesWrap.appendChild(yearSection);
      });
    } else {
      archivesContainer.style.display = 'none';
    }
  }
}

let smoothWheelTarget = null;
let smoothWheelRaf = null;
let lastScrollTunnelX = 0;

function updateRibbonSpacers() {
  const scroller = document.getElementById('filmStripScroller');
  const grid = document.getElementById('examGrid');
  if (!scroller || !grid) return;
  const firstCard = grid.querySelector('.exam-card');
  const lead = grid.querySelector('.film-strip-spacer-lead');
  const trail = grid.querySelector('.film-strip-spacer-trail');
  if (!firstCard || !lead || !trail) return;
  const cardW = firstCard.offsetWidth || 368;
  const gap = 22;
  const pad = Math.max(0, (scroller.clientWidth - cardW) * 0.5 - gap);
  const px = `${pad.toFixed(1)}px`;
  lead.style.flexBasis = px;
  lead.style.minWidth = px;
  lead.style.width = px;
  trail.style.flexBasis = px;
  trail.style.minWidth = px;
  trail.style.width = px;
}

function getCardScrollLeft(idx) {
  const scroller = document.getElementById('filmStripScroller');
  const cards = Array.from(document.querySelectorAll('#examGrid .exam-card'));
  if (!scroller || !cards.length) return 0;
  const clamped = Math.max(0, Math.min(cards.length - 1, idx));
  const card = cards[clamped];
  return Math.max(0, card.offsetLeft + card.offsetWidth * 0.5 - scroller.clientWidth * 0.5);
}

function scrollToCardIndex(idx, smooth = true) {
  const scroller = document.getElementById('filmStripScroller');
  if (!scroller || !activeDeckExams.length) return;
  const target = getCardScrollLeft(idx);
  smoothWheelTarget = null;
  if (smooth) {
    scroller.scrollTo({ left: target, behavior: 'smooth' });
  } else {
    scroller.scrollLeft = target;
  }
}

function updateFilmRollFocus() {
  const scroller = document.getElementById('filmStripScroller');
  const cards = Array.from(document.querySelectorAll('#examGrid .exam-card'));
  if (!scroller || !cards.length) return;

  const viewportCenter = scroller.scrollLeft + scroller.clientWidth * 0.5;
  let closestIdx = 0;
  let closestDist = Infinity;

  cards.forEach((card, idx) => {
    const cardCenter = card.offsetLeft + card.offsetWidth * 0.5;
    const dist = Math.abs(cardCenter - viewportCenter);
    const pitch = (card.offsetWidth || 368) + 22;
    const norm = Math.min(1, dist / Math.max(1, pitch));
    const scale = 1.03 - norm * 0.11;
    const opacity = 1 - norm * 0.34;
    card.style.setProperty('--frame-scale', scale.toFixed(3));
    card.style.setProperty('--frame-opacity', opacity.toFixed(3));
    if (dist < closestDist) {
      closestDist = dist;
      closestIdx = idx;
    }
  });

  const deltaScroll = scroller.scrollLeft - lastScrollTunnelX;
  lastScrollTunnelX = scroller.scrollLeft;
  if (Math.abs(deltaScroll) > 0.2) {
    tunnelTravelTarget += deltaScroll * 0.008;
  }

  activeDeckIndex = closestIdx;
  cards.forEach((card, idx) => {
    card.classList.toggle('is-front', idx === closestIdx);
    card.classList.toggle('is-behind', idx !== closestIdx);
  });

  syncScrollbarUI();
}

function syncScrollbarUI() {
  const scroller = document.getElementById('filmStripScroller');
  const track = document.getElementById('filmScrollbarTrack');
  const thumb = document.getElementById('filmScrollbarThumb');
  const sprockets = document.getElementById('filmScrollbarSprockets');
  const leftSpool = document.getElementById('filmSpoolLeft');
  const rightSpool = document.getElementById('filmSpoolRight');
  const activeNameEl = document.getElementById('filmActiveName');
  const counterEl = document.getElementById('filmReelCounter');

  const total = activeDeckExams.length;
  if (activeNameEl && total > 0) {
    const activeExam = activeDeckExams[activeDeckIndex];
    const code = String(activeDeckIndex + 1).padStart(2, '0');
    activeNameEl.textContent = `REEL ${code} · ${activeExam ? activeExam.name : ''}`;
  }
  if (counterEl) {
    const cur = total > 0 ? String(activeDeckIndex + 1).padStart(2, '0') : '00';
    const tot = String(total).padStart(2, '0');
    counterEl.textContent = `${cur} / ${tot}`;
  }

  const ticks = document.querySelectorAll('#filmScrollbarTicks .film-scrollbar-tick');
  ticks.forEach((t, idx) => t.classList.toggle('active', idx === activeDeckIndex));

  if (!scroller || !track || !thumb) return;
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const trackW = track.clientWidth || 300;
  const thumbW = maxScroll > 0
    ? Math.max(52, Math.min(132, (scroller.clientWidth / Math.max(1, scroller.scrollWidth)) * trackW))
    : Math.max(52, trackW - 4);
  const usableTrack = Math.max(0, trackW - thumbW - 4);
  const progress = maxScroll > 0 ? Math.min(1, Math.max(0, scroller.scrollLeft / maxScroll)) : 0;
  const thumbX = progress * usableTrack;

  thumb.style.width = `${thumbW.toFixed(1)}px`;
  thumb.style.transform = `translateX(${thumbX.toFixed(1)}px)`;

  if (sprockets) {
    sprockets.style.backgroundPositionX = `${(-scroller.scrollLeft * 0.35).toFixed(1)}px`;
  }
  const spoolDeg = scroller.scrollLeft * 0.35;
  if (leftSpool) leftSpool.style.transform = `rotate(${spoolDeg.toFixed(1)}deg)`;
  if (rightSpool) rightSpool.style.transform = `rotate(${spoolDeg.toFixed(1)}deg)`;
}

function renderDeckPills() {
  const bar = document.getElementById('filmReplayBar');
  const ticksWrap = document.getElementById('filmScrollbarTicks');
  if (!bar) return;

  const total = activeDeckExams.length;
  if (total === 0) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';

  if (ticksWrap) {
    ticksWrap.innerHTML = '';
    activeDeckExams.forEach((_, idx) => {
      const tick = document.createElement('span');
      tick.className = `film-scrollbar-tick${idx === activeDeckIndex ? ' active' : ''}`;
      ticksWrap.appendChild(tick);
    });
  }

  requestAnimationFrame(() => {
    syncScrollbarUI();
  });
}

function selectTunnelCard(idx) {
  if (!activeDeckExams.length) return;
  const total = activeDeckExams.length;
  const next = ((idx % total) + total) % total;
  activeDeckIndex = next;
  scrollToCardIndex(next, true);
}

function stepTunnelDeck(delta) {
  if (!activeDeckExams.length) return;
  const total = activeDeckExams.length;
  if (total <= 1) return;
  const next = (activeDeckIndex + delta + total) % total;
  selectTunnelCard(next);
}

function toggleFilmAutoReplay() {
  const btn = document.getElementById('filmReplayToggle');
  const playIcon = btn?.querySelector('.replay-icon-play');
  const pauseIcon = btn?.querySelector('.replay-icon-pause');
  if (filmAutoReplayTimer || filmAutoReplayRaf) {
    if (filmAutoReplayTimer) {
      clearInterval(filmAutoReplayTimer);
      filmAutoReplayTimer = null;
    }
    if (filmAutoReplayRaf) {
      cancelAnimationFrame(filmAutoReplayRaf);
      filmAutoReplayRaf = null;
    }
    btn?.classList.remove('playing');
    if (playIcon) playIcon.style.display = '';
    if (pauseIcon) pauseIcon.style.display = 'none';
    return;
  }
  const scroller = document.getElementById('filmStripScroller');
  if (!scroller || activeDeckExams.length <= 1) return;
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  if (maxScroll <= 0) return;

  btn?.classList.add('playing');
  if (playIcon) playIcon.style.display = 'none';
  if (pauseIcon) pauseIcon.style.display = '';
  smoothWheelTarget = null;

  if (scroller.scrollLeft >= maxScroll - 2) filmAutoReplayDir = -1;
  else if (scroller.scrollLeft <= 2) filmAutoReplayDir = 1;

  let lastTs = performance.now();
  const pxPerSec = 360;

  function tick(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    const currentMax = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (currentMax <= 0) {
      stopFilmAutoReplay();
      return;
    }
    let next = scroller.scrollLeft + filmAutoReplayDir * pxPerSec * dt;
    if (next >= currentMax) {
      next = currentMax;
      filmAutoReplayDir = -1;
    } else if (next <= 0) {
      next = 0;
      filmAutoReplayDir = 1;
    }
    scroller.scrollLeft = next;
    filmAutoReplayRaf = requestAnimationFrame(tick);
  }
  filmAutoReplayRaf = requestAnimationFrame(tick);
}

function stopFilmAutoReplay() {
  if (filmAutoReplayTimer || filmAutoReplayRaf) toggleFilmAutoReplay();
}

function driveSmoothWheelScroll(delta) {
  const scroller = document.getElementById('filmStripScroller');
  if (!scroller) return;
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  if (maxScroll <= 0) return;

  if (smoothWheelTarget === null) smoothWheelTarget = scroller.scrollLeft;
  smoothWheelTarget = Math.max(0, Math.min(maxScroll, smoothWheelTarget + delta));

  if (smoothWheelRaf) return;
  function tick() {
    if (smoothWheelTarget === null) {
      smoothWheelRaf = null;
      return;
    }
    const diff = smoothWheelTarget - scroller.scrollLeft;
    if (Math.abs(diff) < 0.75) {
      scroller.scrollLeft = smoothWheelTarget;
      smoothWheelTarget = null;
      smoothWheelRaf = null;
      return;
    }
    scroller.scrollLeft += diff * 0.22;
    smoothWheelRaf = requestAnimationFrame(tick);
  }
  smoothWheelRaf = requestAnimationFrame(tick);
}

function initFilmReplayBar() {
  const scroller = document.getElementById('filmStripScroller');
  const track = document.getElementById('filmScrollbarTrack');
  const thumb = document.getElementById('filmScrollbarThumb');
  if (!scroller || !track) return;

  let scrollRaf = null;
  if (typeof ResizeObserver !== 'undefined') {
    const scrollerObs = new ResizeObserver(() => {
      updateRibbonSpacers();
      updateFilmRollFocus();
    });
    scrollerObs.observe(scroller);
  }
  scroller.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      updateFilmRollFocus();
    });
  }, { passive: true });

  let isDragging = false;
  let thumbGrabOffset = 0;

  function scrollFromClientX(clientX, useGrabOffset) {
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    if (maxScroll <= 0) return;
    const rect = track.getBoundingClientRect();
    const thumbW = thumb ? thumb.offsetWidth : 68;
    const usableTrack = Math.max(1, rect.width - thumbW - 4);
    const rawX = clientX - rect.left - (useGrabOffset ? thumbGrabOffset : thumbW * 0.5) - 2;
    const clampedX = Math.max(0, Math.min(usableTrack, rawX));
    scroller.scrollLeft = (clampedX / usableTrack) * maxScroll;
  }

  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopFilmAutoReplay();
    smoothWheelTarget = null;
    isDragging = true;
    const thumbRect = thumb ? thumb.getBoundingClientRect() : null;
    if (thumbRect && e.clientX >= thumbRect.left && e.clientX <= thumbRect.right) {
      thumbGrabOffset = e.clientX - thumbRect.left;
    } else {
      thumbGrabOffset = (thumb ? thumb.offsetWidth : 68) * 0.5;
      scrollFromClientX(e.clientX, true);
    }
    track.classList.add('is-scrubbing');
    try { track.setPointerCapture(e.pointerId); } catch {}
  });

  track.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    scrollFromClientX(e.clientX, true);
  });

  function endDrag(e) {
    if (!isDragging) return;
    isDragging = false;
    track.classList.remove('is-scrubbing');
    try { track.releasePointerCapture(e.pointerId); } catch {}
  }

  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);

  track.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    stopFilmAutoReplay();
    driveSmoothWheelScroll(delta * 1.35);
  }, { passive: false });
}

function createExamCard(exam, isArchived, index = 0) {
  const card = document.createElement('div');
  card.className = `exam-card${isArchived ? ' archived' : ''}`;
  card.dataset.id = exam._id;
  card.style.setProperty('--exam-color', exam.color || '#a78bfa');

  card.onclick = () => {
    if (isArchived) {
      window.location.href = `/dashboard?exam=${exam._id}`;
      return;
    }
    // Clicking cards behind does NOT scroll; only centered reel opens workspace
    if (card.classList.contains('is-front') || index === activeDeckIndex) {
      stopFilmAutoReplay();
      card.classList.add('is-entering');
      tunnelTravelTarget += 2.2;
      setTimeout(() => {
        window.location.href = `/dashboard?exam=${exam._id}`;
      }, 210);
    }
  };

  const parsedDate = exam.examDate ? new Date(exam.examDate) : null;
  const dateStr = parsedDate && !isNaN(parsedDate)
    ? parsedDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : 'No target date';

  let statusBadge = isArchived ? 'Archived' : 'Active';
  if (!isArchived && parsedDate && !isNaN(parsedDate)) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(parsedDate);
    target.setHours(0, 0, 0, 0);
    const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
    if (diffDays > 0) statusBadge = `${diffDays}d left`;
    else if (diffDays === 0) statusBadge = 'Due today';
    else statusBadge = 'Past target';
  }

  const batchLabel = isArchived && exam.batchLabel ? exam.batchLabel : '';
  const scheduleStr = exam.examTimeRange ? ` · ${exam.examTimeRange}` : '';
  const reelCode = `REEL ${String(index + 1).padStart(2, '0')}`;

  card.innerHTML = `
    <div class="film-card-sprockets top" aria-hidden="true"></div>
    <div class="exam-card-top">
      <div class="exam-status-chip">
        <span class="exam-color-dot"></span>
        <span>${statusBadge}</span>
      </div>
      ${`<div class="film-reel-tag"><svg class="film-wool-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="6.5" r="1.2" fill="currentColor"/><circle cx="12" cy="17.5" r="1.2" fill="currentColor"/><circle cx="6.5" cy="12" r="1.2" fill="currentColor"/><circle cx="17.5" cy="12" r="1.2" fill="currentColor"/></svg><span>${isArchived ? 'ARC' : reelCode}</span></div>`}
      <div class="exam-card-actions">
        ${!isArchived ? `<button class="archive-btn" onclick="event.stopPropagation(); openArchiveModal('${exam._id}', 'archive')" title="Archive Goal">⚑</button>` : ''}
        ${isArchived ? `<button class="unarchive-btn" onclick="event.stopPropagation(); openArchiveModal('${exam._id}', 'unarchive')" title="Restore to Active">↩</button>` : ''}
        ${isArchived ? `<button class="batch-edit-btn" onclick="event.stopPropagation(); openBatchNameModal('${exam._id}', '${(exam.batchLabel || '').replace(/'/g, "\\'")}')" title="Edit Batch Label"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>` : ''}
        <button class="delete-btn" onclick="event.stopPropagation(); openDeleteModal('${exam._id}')" title="Delete Goal"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
      </div>
    </div>
    <div class="exam-card-body">
      <div class="exam-name">${exam.name}</div>
      ${batchLabel ? `<div class="exam-batch-label">${batchLabel}</div>` : `<div class="exam-card-subtitle">${dateStr}${scheduleStr}</div>`}
    </div>
    <div class="exam-card-footer">
      <div class="exam-date">${isArchived ? dateStr : '35mm Film Reel · Workspace'}</div>
      <span class="exam-open-pill">${isArchived ? 'Open →' : 'Open Reel →'}</span>
    </div>
    <div class="film-card-sprockets bottom" aria-hidden="true"></div>
  `;

  return card;
}



function toggleYear(year) {
  if (expandedYears.has(year)) {
    expandedYears.delete(year);
  } else {
    expandedYears.add(year);
  }
  loadExams();
}

// ─── Modals ───
async function openModal() {
  // Set min date to today
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('examDate').setAttribute('min', today);

  // Load archived exam suggestions
  try {
    const res = await fetch('/api/archived-exam-names');
    archivedSuggestions = await res.json();
  } catch { archivedSuggestions = []; }

  const suggestionsContainer = document.getElementById('examSuggestions');
  const chipsContainer = document.getElementById('suggestionsChips');
  
  if (archivedSuggestions.length > 0) {
    suggestionsContainer.style.display = '';
    chipsContainer.innerHTML = '';
    archivedSuggestions.forEach(s => {
      const chip = document.createElement('button');
      chip.className = 'suggestion-chip';
      chip.style.setProperty('--chip-color', s.color);
      chip.innerHTML = `<span class="chip-dot" style="background:${s.color}"></span>${s.baseName}`;
      chip.onclick = () => selectSuggestion(s);
      chipsContainer.appendChild(chip);
    });
  } else {
    suggestionsContainer.style.display = 'none';
  }

  selectedSuggestion = null;
  document.getElementById('examBaseName').value = '';
  document.getElementById('addModal').classList.add('active');
  document.getElementById('examName').focus();
}

function selectSuggestion(s) {
  selectedSuggestion = s;
  document.getElementById('examName').value = s.baseName;
  document.getElementById('examColor').value = s.color;
  document.getElementById('examBaseName').value = s.baseName;

  // Highlight the selected chip
  document.querySelectorAll('.suggestion-chip').forEach(c => c.classList.remove('selected'));
  event.currentTarget.classList.add('selected');
}

function closeModal() {
  document.getElementById('addModal').classList.remove('active');
  document.getElementById('examName').value = '';
  document.getElementById('examDate').value = '';
  document.getElementById('examColor').value = '#a78bfa';
  document.getElementById('examBaseName').value = '';
  selectedSuggestion = null;
  // Remove chip selection
  document.querySelectorAll('.suggestion-chip').forEach(c => c.classList.remove('selected'));
}

function openDeleteModal(id) {
  deleteTargetId = id;
  // Find the exam name to display
  const cards = document.querySelectorAll('.exam-card');
  let examName = 'this exam';
  cards.forEach(card => {
    const nameEl = card.querySelector('.exam-name');
    if (nameEl && card.querySelector(`.delete-btn[onclick*="'${id}'"]`)) examName = nameEl.textContent;
  });
  document.getElementById('deleteExamName').textContent = examName;
  document.getElementById('deleteModal').classList.add('active');
}

function closeDeleteModal() {
  deleteTargetId = null;
  document.getElementById('deleteModal').classList.remove('active');
}

function openBatchNameModal(id, currentLabel) {
  batchEditTargetId = id;
  document.getElementById('batchNameInput').value = currentLabel || '';
  document.getElementById('batchNameModal').classList.add('active');
  document.getElementById('batchNameInput').focus();
}

function closeBatchNameModal() {
  batchEditTargetId = null;
  document.getElementById('batchNameModal').classList.remove('active');
}

async function saveBatchName() {
  if (!batchEditTargetId) return;
  const batchLabel = document.getElementById('batchNameInput').value.trim();
  if (!batchLabel) return;
  await fetch(`/api/exams/${batchEditTargetId}/batch-name`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ batchLabel })
  });
  closeBatchNameModal();
  loadExams();
}

// ─── CRUD ───
async function createExam() {
  const name = document.getElementById('examName').value.trim();
  if (!name) return;

  const examDate = document.getElementById('examDate').value || null;
  const color = document.getElementById('examColor').value;
  const baseName = document.getElementById('examBaseName').value || name;

  // Read time range
  let examTimeRange = '';
  const sh = document.getElementById('examStartHour').value;
  const sm = document.getElementById('examStartMin').value;
  const sp = document.getElementById('examStartPeriod').value;
  const eh = document.getElementById('examEndHour').value;
  const em = document.getElementById('examEndMin').value;
  const ep = document.getElementById('examEndPeriod').value;

  if (sh && eh) {
    examTimeRange = `${sh}:${sm} ${sp} - ${eh}:${em} ${ep}`;
  }

  // Client-side past-date check
  if (examDate) {
    const selected = new Date(examDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    selected.setHours(0, 0, 0, 0);
    if (selected < today) {
      alert('Exam date cannot be in the past.');
      return;
    }
  }

  // Overlap warning — check if another exam is on the same date & time overlaps
  if (examDate && examTimeRange) {
    try {
      const res = await fetch('/api/exams');
      const allExams = await res.json();
      const sameDayExams = allExams.filter(ex => !ex.isArchived && ex.examDate && new Date(ex.examDate).toISOString().split('T')[0] === examDate && ex.examTimeRange);
      const overlaps = sameDayExams.filter(ex => checkTimeOverlap(examTimeRange, ex.examTimeRange));
      if (overlaps.length > 0) {
        const names = overlaps.map(e => e.name).join(', ');
        if (!confirm(`⚠ Timing overlap detected!\n\nThis exam's timing overlaps with: ${names}\non ${examDate}.\n\nProceed anyway?`)) return;
      }
    } catch {}
  }

  // If from suggestion, pass sections along
  const payload = { name, examDate, color, baseName, examTimeRange, sections: [] };
  if (selectedSuggestion && selectedSuggestion.sections) {
    payload.sections = selectedSuggestion.sections;
  }

  const res = await fetch('/api/exams', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const data = await res.json();
    alert(data.error || 'Failed to create exam');
    return;
  }

  try {
    const created = await res.json();
    pendingEmergeGoalId = created?._id ? String(created._id) : null;
  } catch {
    pendingEmergeGoalId = null;
  }
  tunnelTravelTarget += 2.6;

  closeModal();
  loadExams();
}

// Utility: parse "HH:MM AM/PM" to minutes since midnight
function parseTimeToMin(str) {
  const m = (str || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!m) return null;
  let h = parseInt(m[1]);
  if (m[3].toUpperCase() === 'PM' && h !== 12) h += 12;
  if (m[3].toUpperCase() === 'AM' && h === 12) h = 0;
  return h * 60 + parseInt(m[2]);
}

function checkTimeOverlap(range1, range2) {
  const parts1 = range1.split('-').map(s => s.trim());
  const parts2 = range2.split('-').map(s => s.trim());
  const s1 = parseTimeToMin(parts1[0]), e1 = parseTimeToMin(parts1[1]);
  const s2 = parseTimeToMin(parts2[0]), e2 = parseTimeToMin(parts2[1]);
  if (s1 === null || e1 === null || s2 === null || e2 === null) return false;
  return s1 < e2 && s2 < e1;
}

// ─── Archive / Unarchive Modal ───
function openArchiveModal(id, mode) {
  archiveTargetId = id;
  archiveMode = mode;
  const title = document.getElementById('archiveModalTitle');
  const msg = document.getElementById('archiveModalMsg');
  const btn = document.getElementById('confirmArchiveBtn');
  // Find exam name
  let examName = 'this exam';
  const cards = document.querySelectorAll('.exam-card');
  cards.forEach(card => {
    const nameEl = card.querySelector('.exam-name');
    if (nameEl && (card.querySelector(`.archive-btn[onclick*="'${id}'"]`) || card.querySelector(`.unarchive-btn[onclick*="'${id}'"]`))) examName = nameEl.textContent;
  });
  if (mode === 'unarchive') {
    title.textContent = 'Restore Exam';
    msg.innerHTML = `Move <strong>${examName}</strong> back to Active Exams?`;
    btn.textContent = 'Restore';
    btn.className = 'btn btn-primary';
  } else {
    title.textContent = 'Archive Exam';
    msg.innerHTML = `Archive <strong>${examName}</strong>? It will be moved to the Archives section and grouped by year.`;
    btn.textContent = 'Archive';
    btn.className = 'btn btn-primary';
  }
  document.getElementById('archiveModal').classList.add('active');
}

function closeArchiveModal() {
  archiveTargetId = null;
  document.getElementById('archiveModal').classList.remove('active');
}

document.getElementById('confirmArchiveBtn').onclick = async () => {
  if (!archiveTargetId || isProcessing) return;
  isProcessing = true;
  try {
    const endpoint = archiveMode === 'unarchive' ? 'unarchive' : 'archive';
    const targetId = archiveTargetId;
    await fetch(`/api/exams/${targetId}/${endpoint}`, { method: 'PUT' });
    if (archiveMode === 'unarchive') {
      pendingEmergeGoalId = String(targetId);
    }
    closeArchiveModal();
    await loadExams();
  } catch (err) {
    console.error('Archive/unarchive failed:', err);
  } finally {
    isProcessing = false;
  }
};

document.getElementById('confirmDeleteBtn').onclick = async () => {
  if (!deleteTargetId) return;
  await fetch(`/api/exams/${deleteTargetId}`, { method: 'DELETE' });
  closeDeleteModal();
  loadExams();
};

document.getElementById('examName').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') createExam();
});

document.getElementById('batchNameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveBatchName();
});

// ─── Init ───
function initTimeDropdowns() {
  ['examStartHour', 'examEndHour'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    for (let h = 1; h <= 12; h++) {
      const o = document.createElement('option');
      o.value = String(h).padStart(2, '0');
      o.textContent = String(h).padStart(2, '0');
      sel.appendChild(o);
    }
  });
}

initTheme();
initTimeDropdowns();
initTunnelCanvas();
initFilmReplayBar();
loadExams();

window.addEventListener('wheel', (e) => {
  if (document.querySelector('.modal-overlay.active, .desk-modal-overlay.active')) return;
  if (e.target.closest('.archive-rail:hover') || e.target.closest('#filmScrollbarTrack')) return;
  // Let native horizontal trackpad scroll handle #filmStripScroller without double-scrolling
  if (e.target.closest('#filmStripScroller') && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    stopFilmAutoReplay();
    return;
  }
  const primaryDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (Math.abs(primaryDelta) < 2) return;
  stopFilmAutoReplay();
  driveSmoothWheelScroll(primaryDelta * 1.25);
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (document.querySelector('.modal-overlay.active, .desk-modal-overlay.active')) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
    stopFilmAutoReplay();
    stepTunnelDeck(1);
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
    stopFilmAutoReplay();
    stepTunnelDeck(-1);
  }
});

if (
  window.location.pathname === '/desk' ||
  new URLSearchParams(window.location.search).get('desk') === '1' ||
  window.location.hash === '#desk'
) {
  if (typeof openMyDesk === 'function') {
    openMyDesk();
  }
}


function saveExamOrder(gridElement) {
  // Always push the Add button to the end
  const addBtn = gridElement.querySelector('.add-exam-card');
  if (addBtn) {
    gridElement.appendChild(addBtn);
  }

  const cards = Array.from(gridElement.querySelectorAll('.exam-card'));
  const updates = cards.map((card, index) => ({
    id: card.dataset.id,
    order: index
  }));

  if (updates.length === 0) return;

  fetch('/api/exams/reorder', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates })
  }).catch(err => console.error('Failed to save order:', err));
}
