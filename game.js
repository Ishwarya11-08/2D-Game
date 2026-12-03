(() => {
  'use strict';

  // =========================================================================
  // 1. Constants & Centralized Game State
  // =========================================================================
  const LOGICAL_WIDTH = 960;
  const LOGICAL_HEIGHT = 600;

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  const GameState = {
    logicalWidth: LOGICAL_WIDTH,
    logicalHeight: LOGICAL_HEIGHT,
    status: 'title', // 'title' | 'playing' | 'paused' | 'level_clear' | 'game_over' | 'victory'
    levelIndex: 0,
    selectedLevelIndex: 0,
    clearedLevels: {},
    score: 0,
    elapsedTime: 0,
    levelTime: 0,
    failReason: '',

    input: {
      haul: false,
      slack: false,
      vent: false,
      brakeToggleQueued: false,
      pointerDown: false,
      pointerOnCapstan: false,
      pointerX: 0,
      pointerY: 0,
      prevPointerAngle: 0,
    },

    water: {
      baseY: 388,
      nodeCount: 49,
      nodes: [],
      waveAmp: 8,
      waveFreq: 1.8,
      currentSpeed: -24, // negative pushes barge left (away from dock)
      surgeAmp: 10,
      surgeFreq: 0.7,
      splashes: [],
    },

    capstan: {
      id: 'A',
      name: 'Pier Winch',
      x: 144,
      y: 318,
      radius: 27,
      angle: 0,
      angularVelocity: 0,
      brakeEngaged: false,
      ratchetAccumulator: 0,
      pressure: 0,
      overpressureTimer: 0,
      visualState: 'selected',
      power: 1,
      linkedTo: null,
    },
    capstans: [],
    selectedCapstanIndex: 0,

    chain: {
      linkCount: 22,
      links: [],
      currentLength: 520,
      minLength: 42,
      maxLength: 740,
      tension: 0, // 0..1
      snapped: false,
    },

    barge: {
      x: 680,
      y: 374,
      width: 170,
      height: 52,
      vx: 0,
      vy: 0,
      angle: 0,
      angularVel: 0,
      mass: 2.2,
      hullIntegrity: 100,
      dockedTime: 0,
      requiredDockTime: 1.6,
      berthMinX: 190,
      berthMaxX: 350,
    },

    pressure: {
      value: 0, // 0..100
      max: 100,
      overpressureTimer: 0,
      overpressureLimit: 1.8,
      ventCooldown: 0,
      steamParticles: [],
    },

    obstacles: [],
    camera: {
      shakeTime: 0,
      shakeMag: 0,
    },
    sound: {
      muted: false,
      volume: 0.8,
    },
  };

  // =========================================================================
  // 2. Sound System (Procedural Web Audio API)
  // =========================================================================
  const SoundSystem = {
    ctx: null,

    ensureContext() {
      if (GameState.sound.muted) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },

    playTone(freq, duration = 0.1, type = 'triangle', volume = 0.09, slideTo = null) {
      const ctx = this.ensureContext();
      if (!ctx || GameState.sound.volume <= 0.01) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const scaledVol = Math.max(0.001, volume * GameState.sound.volume);
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(scaledVol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    },

    ratchetClick(pitchScale = 1) {
      this.playTone(170 * pitchScale, 0.045, 'square', 0.045, 95);
    },

    brakeToggle(engaged) {
      this.playTone(engaged ? 220 : 340, 0.09, 'triangle', 0.09, engaged ? 140 : 420);
    },

    ventSteam() {
      this.playTone(480, 0.16, 'sawtooth', 0.04, 180);
    },

    splash() {
      this.playTone(210, 0.14, 'sine', 0.07, 90);
    },

    collision() {
      this.playTone(115, 0.22, 'sawtooth', 0.11, 52);
    },

    alarmBeep() {
      this.playTone(690, 0.09, 'square', 0.05);
    },

    levelClear() {
      [392, 493.88, 587.33, 783.99].forEach((f, idx) => {
        setTimeout(() => this.playTone(f, 0.22, 'triangle', 0.11), idx * 90);
      });
    },

    gameOver() {
      [260, 210, 155].forEach((f, idx) => {
        setTimeout(() => this.playTone(f, 0.24, 'sawtooth', 0.09), idx * 110);
      });
    },
  };

  // =========================================================================
  // 3. Level Progression System
  // =========================================================================
  const LevelSystem = {
    levels: [
      {
        id: 1,
        name: 'Calm Harbor Basin',
        subtitle: 'Haul the barge into the glowing Berth Zone while keeping pressure below 100%.',
        startX: 700,
        berthMinX: 205,
        berthMaxX: 365,
        currentSpeed: -22,
        surgeAmp: 6,
        waveAmp: 7,
        pressureBuildRate: 18,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
        ],
        obstacles: [],
      },
      {
        id: 2,
        name: 'Outbound Ebb Tide',
        subtitle: 'Stronger ebb current pulls the barge seaward. Use Brake (B) and Vent (V) wisely.',
        startX: 730,
        berthMinX: 200,
        berthMaxX: 350,
        currentSpeed: -36,
        surgeAmp: 12,
        waveAmp: 10,
        pressureBuildRate: 23,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
          { id: 'C', name: 'Bluff Anchor', x: 44, y: 218, radius: 23, power: 0.9, linkedTo: 1 },
        ],
        obstacles: [
          { type: 'buoy', x: 520, y: 378, baseY: 378, radius: 18, phase: 0.4 },
        ],
      },
      {
        id: 3,
        name: 'Reef Narrows',
        subtitle: 'Time your hauling as swells lift the barge over submerged reef markers.',
        startX: 745,
        berthMinX: 200,
        berthMaxX: 345,
        currentSpeed: -42,
        surgeAmp: 16,
        waveAmp: 13,
        pressureBuildRate: 26,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
          { id: 'C', name: 'Bluff Anchor', x: 44, y: 218, radius: 23, power: 0.9, linkedTo: 1 },
        ],
        obstacles: [
          { type: 'reef', x: 585, y: 422, baseY: 422, radius: 24, phase: 0 },
          { type: 'buoy', x: 425, y: 380, baseY: 380, radius: 18, phase: 1.5 },
        ],
      },
      {
        id: 4,
        name: 'Lock Gate Surge',
        subtitle: 'Hydraulic lock gates cycle open and shut. Hold position with the Brake!',
        startX: 755,
        berthMinX: 195,
        berthMaxX: 340,
        currentSpeed: -48,
        surgeAmp: 20,
        waveAmp: 14,
        pressureBuildRate: 29,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
          { id: 'C', name: 'Bluff Anchor', x: 44, y: 218, radius: 23, power: 0.9, linkedTo: 1 },
          { id: 'D', name: 'Quay Winch', x: 84, y: 368, radius: 23, power: 1.05, linkedTo: 0 },
        ],
        obstacles: [
          { type: 'gate', x: 470, y: 315, width: 22, height: 110, phase: 0.2, period: 5.2 },
          { type: 'reef', x: 620, y: 426, baseY: 426, radius: 24, phase: 0 },
        ],
      },
      {
        id: 5,
        name: 'Tempest Mooring',
        subtitle: 'Final Shift: heavy storm swells, twin hazards, and surging boiler pressure.',
        startX: 770,
        berthMinX: 195,
        berthMaxX: 335,
        currentSpeed: -56,
        surgeAmp: 24,
        waveAmp: 17,
        pressureBuildRate: 33,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
          { id: 'C', name: 'Bluff Anchor', x: 44, y: 218, radius: 23, power: 0.9, linkedTo: 1 },
          { id: 'D', name: 'Quay Winch', x: 84, y: 368, radius: 23, power: 1.05, linkedTo: 0 },
        ],
        obstacles: [
          { type: 'gate', x: 445, y: 315, width: 22, height: 112, phase: 1.1, period: 4.8 },
          { type: 'buoy', x: 605, y: 378, baseY: 378, radius: 19, phase: 2.0 },
          { type: 'reef', x: 530, y: 428, baseY: 428, radius: 23, phase: 0 },
        ],
      },
    ],

    getCurrentLevel() {
      return this.levels[GameState.levelIndex] || this.levels[0];
    },

    loadLevel(index) {
      GameState.levelIndex = clamp(index, 0, this.levels.length - 1);
      const lvl = this.getCurrentLevel();

      GameState.levelTime = 0;
      GameState.failReason = '';

      // Reset Water
      GameState.water.currentSpeed = lvl.currentSpeed;
      GameState.water.surgeAmp = lvl.surgeAmp;
      GameState.water.waveAmp = lvl.waveAmp;
      GameState.water.splashes = [];
      WaterSystem.init();

      // Reset Capstan Nodes
      GameState.capstans = lvl.capstanNodes.map((n, idx) => ({
        ...n,
        angle: 0,
        angularVelocity: 0,
        brakeEngaged: false,
        ratchetAccumulator: 0,
        pressure: 0,
        overpressureTimer: 0,
        visualState: idx === 0 ? 'selected' : 'inactive',
      }));
      GameState.selectedCapstanIndex = 0;
      GameState.capstan = GameState.capstans[0];

      // Reset Barge
      GameState.barge.x = lvl.startX;
      GameState.barge.y = GameState.water.baseY - 12;
      GameState.barge.vx = 0;
      GameState.barge.vy = 0;
      GameState.barge.angle = 0;
      GameState.barge.angularVel = 0;
      GameState.barge.hullIntegrity = 100;
      GameState.barge.dockedTime = 0;
      GameState.barge.berthMinX = lvl.berthMinX;
      GameState.barge.berthMaxX = lvl.berthMaxX;

      // Reset Chain
      const primaryCap = GameState.capstans[0];
      const initialDist = Math.hypot(
        (GameState.barge.x - GameState.barge.width * 0.45) - (primaryCap.x + primaryCap.radius + 4),
        (GameState.barge.y - 6) - (primaryCap.y + 6)
      );
      GameState.chain.currentLength = clamp(initialDist + 16, GameState.chain.minLength, GameState.chain.maxLength);
      GameState.chain.tension = 0;
      GameState.chain.snapped = false;
      ChainSystem.init();

      // Reset Pressure
      GameState.pressure.value = 0;
      GameState.pressure.overpressureTimer = 0;
      GameState.pressure.ventCooldown = 0;
      GameState.pressure.steamParticles = [];

      // Clone obstacles
      GameState.obstacles = lvl.obstacles.map((o) => ({
        ...o,
        active: true,
        hitCooldown: 0,
        gateLift: 0,
      }));
    },
  };

  // =========================================================================
  // 4. Water Simulation System (1D Spring-Column Surface + Current + Splashes)
  // =========================================================================
  const WaterSystem = {
    init() {
      const count = GameState.water.nodeCount;
      GameState.water.nodes = [];
      for (let i = 0; i < count; i++) {
        GameState.water.nodes.push({
          y: GameState.water.baseY,
          vy: 0,
        });
      }
    },

    getSurfaceY(x) {
      const w = GameState.water;
      const nodes = w.nodes;
      if (!nodes.length) return w.baseY;
      const spacing = LOGICAL_WIDTH / (nodes.length - 1);
      const idx = clamp(x / spacing, 0, nodes.length - 1.001);
      const i0 = Math.floor(idx);
      const frac = idx - i0;
      return lerp(nodes[i0].y, nodes[i0 + 1].y, frac);
    },

    getEffectiveCurrent(time) {
      const w = GameState.water;
      return w.currentSpeed - Math.sin(time * w.surgeFreq) * w.surgeAmp;
    },

    disturb(x, velocityImpulse, radiusPx = 36) {
      const nodes = GameState.water.nodes;
      const spacing = LOGICAL_WIDTH / (nodes.length - 1);
      for (let i = 0; i < nodes.length; i++) {
        const nx = i * spacing;
        const dist = Math.abs(nx - x);
        if (dist < radiusPx) {
          const factor = 1 - dist / radiusPx;
          nodes[i].vy += velocityImpulse * factor;
        }
      }
      if (Math.abs(velocityImpulse) > 40) {
        this.spawnSplash(x, this.getSurfaceY(x), 8);
      }
    },

    spawnSplash(x, y, count = 6) {
      for (let i = 0; i < count; i++) {
        GameState.water.splashes.push({
          x: x + (Math.random() - 0.5) * 20,
          y,
          vx: (Math.random() - 0.5) * 90,
          vy: -(40 + Math.random() * 95),
          r: 1.8 + Math.random() * 2.5,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.35,
        });
      }
    },

    update(dt, time) {
      const w = GameState.water;
      const nodes = w.nodes;
      const n = nodes.length;
      const spacing = LOGICAL_WIDTH / (n - 1);
      const stiffness = 85;
      const damping = 3.2;

      // Ambient harbor wave forcing + spring restoring force
      for (let i = 0; i < n; i++) {
        const x = i * spacing;
        const targetY =
          w.baseY +
          Math.sin(x * 0.015 + time * w.waveFreq) * w.waveAmp +
          Math.cos(x * 0.029 - time * (w.waveFreq * 0.72)) * (w.waveAmp * 0.45);
        const disp = targetY - nodes[i].y;
        nodes[i].vy += (disp * stiffness - nodes[i].vy * damping) * dt;
      }

      // Neighbor wave propagation passes
      const spread = 0.24;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          if (i > 0) {
            const delta = nodes[i].y - nodes[i - 1].y;
            nodes[i - 1].vy += delta * spread;
          }
          if (i < n - 1) {
            const delta = nodes[i].y - nodes[i + 1].y;
            nodes[i + 1].vy += delta * spread;
          }
        }
      }

      for (let i = 0; i < n; i++) {
        nodes[i].y += nodes[i].vy * dt;
      }

      // Update splash droplets
      for (let i = w.splashes.length - 1; i >= 0; i--) {
        const s = w.splashes[i];
        s.life += dt;
        if (s.life >= s.maxLife) {
          w.splashes.splice(i, 1);
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.vy += 260 * dt;
      }
    },
  };

  // =========================================================================
  // 5. Capstan Machinery System (Multi-Node Interconnected Capstans)
  // =========================================================================
  const CapstanSystem = {
    getSelected() {
      return GameState.capstans[GameState.selectedCapstanIndex] || GameState.capstan;
    },

    selectNode(index) {
      if (!GameState.capstans.length) return;
      const idx = clamp(index, 0, GameState.capstans.length - 1);
      GameState.selectedCapstanIndex = idx;
      GameState.capstan = GameState.capstans[idx];
      SoundSystem.ratchetClick(1.25);
      this.refreshVisualStates();
    },

    cycleNode() {
      if (!GameState.capstans.length) return;
      this.selectNode((GameState.selectedCapstanIndex + 1) % GameState.capstans.length);
    },

    refreshVisualStates() {
      GameState.capstans.forEach((node, idx) => {
        if (node.pressure >= 78) {
          node.visualState = 'overload';
        } else if (idx === GameState.selectedCapstanIndex) {
          node.visualState = 'selected';
        } else if (Math.abs(node.angularVelocity) > 0.22) {
          node.visualState = 'active';
        } else {
          node.visualState = 'inactive';
        }
      });
    },

    update(dt) {
      const nodes = GameState.capstans;
      if (!nodes.length) return;
      const inp = GameState.input;
      const chain = GameState.chain;
      const selectedIdx = GameState.selectedCapstanIndex;
      const selected = this.getSelected();
      GameState.capstan = selected;

      if (inp.brakeToggleQueued) {
        inp.brakeToggleQueued = false;
        selected.brakeEngaged = !selected.brakeEngaged;
        SoundSystem.brakeToggle(selected.brakeEngaged);
      }

      for (let i = 0; i < nodes.length; i++) {
        const cap = nodes[i];
        const isSel = i === selectedIdx;

        // Direct circular drag on selected capstan wheel
        if (isSel && inp.pointerDown && inp.pointerOnCapstan && !cap.brakeEngaged) {
          const curAngle = Math.atan2(inp.pointerY - cap.y, inp.pointerX - cap.x);
          let dAngle = curAngle - inp.prevPointerAngle;
          while (dAngle > Math.PI) dAngle -= Math.PI * 2;
          while (dAngle < -Math.PI) dAngle += Math.PI * 2;
          inp.prevPointerAngle = curAngle;
          cap.angle += dAngle;
          chain.currentLength = clamp(
            chain.currentLength + dAngle * 24 * cap.power,
            chain.minLength,
            chain.maxLength
          );
          cap.angularVelocity = dAngle / Math.max(0.008, dt);
        } else {
          let driveTorque = 0;
          if (isSel && !cap.brakeEngaged) {
            if (inp.haul) driveTorque -= 11.8;
            if (inp.slack) driveTorque += 10.5;
          }

          // Unbraked nodes feel slight chain back-pull; selected node gets full load
          const loadFactor = isSel ? 5.2 : 1.4;
          const resistance = chain.tension * loadFactor;

          if (cap.brakeEngaged) {
            cap.angularVelocity *= Math.pow(0.002, dt);
          } else {
            cap.angularVelocity += (driveTorque + resistance) * dt;
            cap.angularVelocity *= Math.pow(0.04, dt);
            cap.angularVelocity = clamp(cap.angularVelocity, -5.5, 5.5);
          }

          const deltaAngle = cap.angularVelocity * dt;
          cap.angle += deltaAngle;
          chain.currentLength = clamp(
            chain.currentLength + deltaAngle * 26 * cap.power,
            chain.minLength,
            chain.maxLength
          );
        }

        // Ratchet audio click every ~28 degrees of rotation
        cap.ratchetAccumulator += Math.abs(cap.angularVelocity * dt);
        if (cap.ratchetAccumulator >= 0.48) {
          cap.ratchetAccumulator = 0;
          if (isSel || Math.abs(cap.angularVelocity) > 0.6) {
            SoundSystem.ratchetClick(1 + chain.tension * 0.45);
          }
        }
      }

      this.refreshVisualStates();
    },
  };

  // =========================================================================
  // 6. Chain System (Multi-link Catenary & Tension Constraint)
  // =========================================================================
  const ChainSystem = {
    getCapstanAttach() {
      const lead = GameState.capstans[0] || GameState.capstan;
      return {
        x: lead.x + lead.radius + 4,
        y: lead.y + 6,
      };
    },

    getBargeAttach() {
      const b = GameState.barge;
      const cos = Math.cos(b.angle);
      const sin = Math.sin(b.angle);
      const lx = -b.width * 0.46;
      const ly = -8;
      return {
        x: b.x + lx * cos - ly * sin,
        y: b.y + lx * sin + ly * cos,
      };
    },

    init() {
      const p0 = this.getCapstanAttach();
      const p1 = this.getBargeAttach();
      const count = GameState.chain.linkCount;
      GameState.chain.links = [];
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        GameState.chain.links.push({
          x: lerp(p0.x, p1.x, t),
          y: lerp(p0.y, p1.y, t),
        });
      }
    },

    update(dt) {
      const ch = GameState.chain;
      const p0 = this.getCapstanAttach();
      const p1 = this.getBargeAttach();

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dist = Math.hypot(dx, dy);

      // Compute chain tension (0 when slack, 0..1 when taut/stretched)
      const stretch = dist - ch.currentLength;
      const targetTension = stretch > 0 ? clamp(stretch / 45, 0, 1) : 0;
      ch.tension = lerp(ch.tension, targetTension, clamp(dt * 12, 0, 1));

      // Compute catenary sag for visual links
      const slack = Math.max(0, ch.currentLength - dist);
      const maxSag = clamp(slack * 0.45, 0, 88);
      const count = ch.linkCount;
      if (ch.links.length !== count + 1) this.init();

      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const sagOffset = Math.sin(t * Math.PI) * maxSag;
        const targetX = lerp(p0.x, p1.x, t);
        const targetY = lerp(p0.y, p1.y, t) + sagOffset;
        ch.links[i].x = lerp(ch.links[i].x, targetX, clamp(dt * 24, 0, 1));
        ch.links[i].y = lerp(ch.links[i].y, targetY, clamp(dt * 24, 0, 1));
      }
    },
  };

  // =========================================================================
  // 7. Barge Movement & Buoyancy System
  // =========================================================================
  const BargeSystem = {
    update(dt, time) {
      const b = GameState.barge;
      const ch = GameState.chain;

      // Sample water surface at bow & stern for realistic buoyancy & pitch
      const bowX = b.x - b.width * 0.36;
      const sternX = b.x + b.width * 0.36;
      const bowWaterY = WaterSystem.getSurfaceY(bowX);
      const sternWaterY = WaterSystem.getSurfaceY(sternX);
      const avgWaterY = (bowWaterY + sternWaterY) * 0.5;
      const targetPitch = Math.atan2(sternWaterY - bowWaterY, sternX - bowX);

      // Vertical spring buoyancy
      const submergedDepth = b.y + 8 - avgWaterY;
      const buoyancyForce = -submergedDepth * 28 - b.vy * 4.2;
      b.vy += buoyancyForce * dt;
      b.y += b.vy * dt;

      // Pitch stabilization
      const angleDiff = targetPitch - b.angle;
      b.angularVel += (angleDiff * 18 - b.angularVel * 4.5) * dt;
      b.angle += b.angularVel * dt;

      // Water current drag
      const current = WaterSystem.getEffectiveCurrent(time);
      const dragForce = (current - b.vx) * 2.1;

      // Chain pulling force when taut
      let chainForceX = 0;
      if (!ch.snapped) {
        const p0 = ChainSystem.getCapstanAttach();
        const p1 = ChainSystem.getBargeAttach();
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const dist = Math.hypot(dx, dy) || 1;
        const stretch = dist - ch.currentLength;
        if (stretch > 0) {
          const pull = stretch * 11.5;
          chainForceX = -(dx / dist) * pull;
        }
      }

      // Horizontal acceleration
      const ax = (dragForce + chainForceX) / b.mass;
      b.vx += ax * dt;
      b.x += b.vx * dt;

      // Wake disturbance when moving briskly
      if (Math.abs(b.vx) > 28) {
        WaterSystem.disturb(b.x - b.width * 0.42, b.vx * 0.18 * dt, 24);
      }

      // Check berth zone dwell time
      const inBerth =
        b.x >= b.berthMinX &&
        b.x <= b.berthMaxX &&
        Math.abs(b.vx) < 28 &&
        !ch.snapped;

      if (inBerth) {
        b.dockedTime += dt;
      } else {
        b.dockedTime = Math.max(0, b.dockedTime - dt * 0.8);
      }
    },
  };

  // =========================================================================
  // 8. Pressure Management System
  // =========================================================================
  const PressureSystem = {
    alarmTimer: 0,

    spawnSteam(x, y, count = 4) {
      for (let i = 0; i < count; i++) {
        GameState.pressure.steamParticles.push({
          x: x + (Math.random() - 0.5) * 10,
          y,
          vx: (Math.random() - 0.5) * 35 - 15,
          vy: -(55 + Math.random() * 65),
          r: 4 + Math.random() * 6,
          life: 0,
          maxLife: 0.5 + Math.random() * 0.35,
        });
      }
    },

    update(dt) {
      const pr = GameState.pressure;
      const lvl = LevelSystem.getCurrentLevel();
      const ch = GameState.chain;
      const inp = GameState.input;
      const nodes = GameState.capstans.length ? GameState.capstans : [GameState.capstan];
      const selectedIdx = GameState.selectedCapstanIndex;

      if (pr.ventCooldown > 0) pr.ventCooldown = Math.max(0, pr.ventCooldown - dt);

      let maxNodePressure = 0;
      for (let i = 0; i < nodes.length; i++) {
        const cap = nodes[i];
        const isSel = i === selectedIdx;
        const haulingLoad = isSel && inp.haul && !cap.brakeEngaged ? (0.45 + ch.tension * 1.1) : 0;
        const brakeStrain = cap.brakeEngaged ? ch.tension * 0.35 : 0;
        const build = (haulingLoad + brakeStrain) * lvl.pressureBuildRate;
        const cool = isSel && inp.haul ? 3 : 14;

        cap.pressure = clamp((cap.pressure || 0) + (build - cool) * dt, 0, pr.max);

        // Active Pressure Vent on selected capstan
        if (isSel && inp.vent && cap.pressure > 2) {
          cap.pressure = Math.max(0, cap.pressure - 54 * dt);
          if (Math.random() < 0.45) {
            this.spawnSteam(cap.x - cap.radius - 6, cap.y - 16, 2);
          }
          if (pr.ventCooldown <= 0) {
            SoundSystem.ventSteam();
            pr.ventCooldown = 0.22;
          }
        }

        if (cap.pressure >= 99) {
          cap.overpressureTimer = (cap.overpressureTimer || 0) + dt;
          if (cap.overpressureTimer >= pr.overpressureLimit) {
            ch.snapped = true;
            GameState.failReason = `Capstan ${cap.id} (${cap.name}) overpressured and ruptured the chain!`;
            GameEngine.triggerGameOver();
            return;
          }
        } else {
          cap.overpressureTimer = Math.max(0, (cap.overpressureTimer || 0) - dt * 1.4);
        }

        if (cap.pressure > maxNodePressure) maxNodePressure = cap.pressure;
      }

      const selected = CapstanSystem.getSelected();
      pr.value = selected ? selected.pressure : maxNodePressure;
      pr.overpressureTimer = selected ? selected.overpressureTimer : 0;

      // Warning alarms & steam wisps for overloaded nodes
      if (maxNodePressure >= 99) {
        this.alarmTimer += dt;
        if (this.alarmTimer >= 0.28) {
          this.alarmTimer = 0;
          SoundSystem.alarmBeep();
          const hot = nodes.find((n) => n.pressure >= 99) || selected;
          this.spawnSteam(hot.x - hot.radius - 6, hot.y - 16, 3);
        }
      } else if (maxNodePressure >= 78) {
        this.alarmTimer += dt;
        if (this.alarmTimer >= 0.55) {
          this.alarmTimer = 0;
          SoundSystem.alarmBeep();
        }
      }

      CapstanSystem.refreshVisualStates();

      // Update steam particles
      for (let i = pr.steamParticles.length - 1; i >= 0; i--) {
        const s = pr.steamParticles[i];
        s.life += dt;
        if (s.life >= s.maxLife) {
          pr.steamParticles.splice(i, 1);
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.r += 14 * dt;
      }
    },
  };

  // =========================================================================
  // 9. Physics & Collision Detection System
  // =========================================================================
  const PhysicsSystem = {
    triggerShake(dur, mag) {
      GameState.camera.shakeTime = GameState.elapsedTime + dur;
      GameState.camera.shakeMag = mag;
    },

    update(dt, time) {
      const b = GameState.barge;
      const dockEdgeX = 165;

      // Dock wall collision (prevent barge from slamming through left pier)
      const bowX = b.x - b.width * 0.5;
      if (bowX < dockEdgeX) {
        b.x = dockEdgeX + b.width * 0.5;
        if (b.vx < -48) {
          const impact = Math.abs(b.vx);
          b.hullIntegrity = Math.max(0, b.hullIntegrity - Math.round(impact * 0.25));
          SoundSystem.collision();
          this.triggerShake(0.22, 6);
          WaterSystem.disturb(bowX + 10, 80, 40);
        }
        b.vx = Math.abs(b.vx) * 0.35;
      }

      // Out-of-channel right drift failure
      if (b.x - b.width * 0.5 > LOGICAL_WIDTH + 30) {
        GameState.failReason = 'The barge drifted out past the harbor channel!';
        GameEngine.triggerGameOver();
        return;
      }

      // Update & test obstacles
      const bargeHalfW = b.width * 0.46;
      const bargeHalfH = b.height * 0.44;

      for (const obs of GameState.obstacles) {
        if (obs.hitCooldown > 0) obs.hitCooldown = Math.max(0, obs.hitCooldown - dt);

        if (obs.type === 'buoy') {
          const surfY = WaterSystem.getSurfaceY(obs.x);
          obs.y = surfY - 4 + Math.sin(time * 2.5 + obs.phase) * 3;
          this.resolveCircleVsBarge(obs, b, bargeHalfW, bargeHalfH, 10, 12);
        } else if (obs.type === 'reef') {
          this.resolveCircleVsBarge(obs, b, bargeHalfW, bargeHalfH, 18, 20);
        } else if (obs.type === 'gate') {
          // Oscillating vertical lock gate
          const cycle = (Math.sin((time / obs.period) * Math.PI * 2 + obs.phase) + 1) * 0.5;
          obs.gateLift = cycle * 95; // 0 = closed (down), 95 = lifted open
          const gateBottom = obs.y + obs.height - obs.gateLift;
          const gateLeft = obs.x - obs.width * 0.5;
          const gateRight = obs.x + obs.width * 0.5;

          const bLeft = b.x - bargeHalfW;
          const bRight = b.x + bargeHalfW;
          const bTop = b.y - bargeHalfH;

          if (bRight > gateLeft && bLeft < gateRight && bTop < gateBottom) {
            // Push barge back out of closed gate
            if (b.x < obs.x) b.x = gateLeft - bargeHalfW;
            else b.x = gateRight + bargeHalfW;

            if (obs.hitCooldown <= 0) {
              obs.hitCooldown = 0.65;
              b.hullIntegrity = Math.max(0, b.hullIntegrity - 16);
              GameState.pressure.value = clamp(GameState.pressure.value + 16, 0, 100);
              SoundSystem.collision();
              this.triggerShake(0.22, 6);
              WaterSystem.disturb(obs.x, 90, 38);
            }
            b.vx *= -0.45;
          }
        }
      }

      if (b.hullIntegrity <= 0) {
        GameState.failReason = 'The barge hull sustained critical collision damage!';
        GameEngine.triggerGameOver();
      }
    },

    resolveCircleVsBarge(obs, b, halfW, halfH, hullDmg, pressureSpike) {
      const closestX = clamp(obs.x, b.x - halfW, b.x + halfW);
      const closestY = clamp(obs.y, b.y - halfH, b.y + halfH);
      const dx = closestX - obs.x;
      const dy = closestY - obs.y;
      const distSq = dx * dx + dy * dy;

      if (distSq < obs.radius * obs.radius) {
        const dist = Math.sqrt(distSq) || 0.001;
        const overlap = obs.radius - dist;
        const nx = dx / dist;
        const ny = dy / dist;

        b.x += nx * overlap;
        b.y += ny * overlap * 0.5;

        if (obs.hitCooldown <= 0) {
          obs.hitCooldown = 0.75;
          b.hullIntegrity = Math.max(0, b.hullIntegrity - hullDmg);
          GameState.pressure.value = clamp(GameState.pressure.value + pressureSpike, 0, 100);
          SoundSystem.collision();
          this.triggerShake(0.2, 5);
          WaterSystem.disturb(obs.x, 75, 34);
          b.vx = -b.vx * 0.4 + nx * 42;
        }
      }
    },
  };

  // =========================================================================
  // 10. Player Interaction / Input System
  // =========================================================================
  const InputSystem = {
    canvas: null,

    toLogicalPoint(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left) * (LOGICAL_WIDTH / rect.width),
        y: (clientY - rect.top) * (LOGICAL_HEIGHT / rect.height),
      };
    },

    init(canvas) {
      this.canvas = canvas;

      // Keyboard controls
      window.addEventListener('keydown', (e) => {
        if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight' || e.key === ' ') {
          if (GameState.status === 'playing') e.preventDefault();
          GameState.input.haul = true;
        } else if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
          if (GameState.status === 'playing') e.preventDefault();
          GameState.input.slack = true;
        } else if (e.key === 'v' || e.key === 'V' || e.key === 'Shift') {
          GameState.input.vent = true;
        } else if (e.key === 'b' || e.key === 'B') {
          if (!e.repeat && GameState.status === 'playing') {
            GameState.input.brakeToggleQueued = true;
          }
        } else if (e.key === 'Tab' && !e.repeat) {
          if (GameState.status === 'playing') {
            e.preventDefault();
            CapstanSystem.cycleNode();
            GameEngine.syncHUD();
          }
        } else if (['1', '2', '3', '4'].includes(e.key) && !e.repeat) {
          const idx = Number(e.key) - 1;
          if (GameState.status === 'playing' && idx < GameState.capstans.length) {
            CapstanSystem.selectNode(idx);
            GameEngine.syncHUD();
          }
        } else if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
          GameEngine.togglePause();
        } else if ((e.key === 'r' || e.key === 'R') && !e.repeat) {
          if (GameState.status !== 'title') GameEngine.restartLevel();
        } else if ((e.key === 'm' || e.key === 'M') && !e.repeat) {
          GameEngine.toggleMute();
        } else if (e.key === 'Escape' && !e.repeat) {
          if (!GameEngine.elInstructionsModal.classList.contains('hidden')) {
            GameEngine.closeInstructions();
          } else if (GameState.status !== 'title') {
            GameEngine.returnToMenu();
          }
        }
      });

      window.addEventListener('keyup', (e) => {
        if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight' || e.key === ' ') {
          GameState.input.haul = false;
        } else if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
          GameState.input.slack = false;
        } else if (e.key === 'v' || e.key === 'V' || e.key === 'Shift') {
          GameState.input.vent = false;
        }
      });

      // Direct pointer/touch cranking & node selection on the 960x600 canvas
      const onPointerDown = (clientX, clientY) => {
        if (GameState.status !== 'playing') return;
        const pt = this.toLogicalPoint(clientX, clientY);
        GameState.input.pointerDown = true;
        GameState.input.pointerX = pt.x;
        GameState.input.pointerY = pt.y;

        // Check if player clicked any capstan node
        let hitIdx = -1;
        let hitDist = Infinity;
        GameState.capstans.forEach((node, idx) => {
          const d = Math.hypot(pt.x - node.x, pt.y - node.y);
          if (d <= node.radius + 22 && d < hitDist) {
            hitDist = d;
            hitIdx = idx;
          }
        });

        if (hitIdx !== -1) {
          if (hitIdx !== GameState.selectedCapstanIndex) {
            CapstanSystem.selectNode(hitIdx);
            GameEngine.syncHUD();
          }
          const cap = CapstanSystem.getSelected();
          GameState.input.pointerOnCapstan = true;
          GameState.input.prevPointerAngle = Math.atan2(pt.y - cap.y, pt.x - cap.x);
        } else {
          GameState.input.pointerOnCapstan = false;
          // Clicking water creates an interactive ripple
          if (pt.y > GameState.water.baseY - 30) {
            WaterSystem.disturb(pt.x, 70, 32);
            SoundSystem.splash();
          }
        }
      };

      const onPointerMove = (clientX, clientY) => {
        if (!GameState.input.pointerDown) return;
        const pt = this.toLogicalPoint(clientX, clientY);
        GameState.input.pointerX = pt.x;
        GameState.input.pointerY = pt.y;
      };

      const onPointerUp = () => {
        GameState.input.pointerDown = false;
        GameState.input.pointerOnCapstan = false;
      };

      canvas.addEventListener('pointerdown', (e) => {
        canvas.setPointerCapture(e.pointerId);
        onPointerDown(e.clientX, e.clientY);
      });
      canvas.addEventListener('pointermove', (e) => onPointerMove(e.clientX, e.clientY));
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);

      // Hold-button bindings for mobile & desktop Control Deck
      this.bindHoldButton('ctrl-haul', 'haul');
      this.bindHoldButton('ctrl-slack', 'slack');
      this.bindHoldButton('ctrl-vent', 'vent');

      document.getElementById('ctrl-brake').addEventListener('click', () => {
        if (GameState.status === 'playing') {
          GameState.input.brakeToggleQueued = true;
        }
      });

      document.getElementById('ctrl-switch').addEventListener('click', () => {
        if (GameState.status === 'playing') {
          CapstanSystem.cycleNode();
          GameEngine.syncHUD();
        }
      });
    },

    bindHoldButton(id, inputField) {
      const btn = document.getElementById(id);
      const start = (e) => {
        e.preventDefault();
        GameState.input[inputField] = true;
        btn.classList.add('active');
      };
      const stop = () => {
        GameState.input[inputField] = false;
        btn.classList.remove('active');
      };
      btn.addEventListener('pointerdown', start);
      btn.addEventListener('pointerup', stop);
      btn.addEventListener('pointerleave', stop);
      btn.addEventListener('pointercancel', stop);
    },
  };

  // =========================================================================
  // 11. Rendering System (Layered Sheltered Cove & Tidepool, Fixed 960x600)
  // =========================================================================
  const Renderer = {
    render(ctx) {
      const t = GameState.elapsedTime;
      ctx.save();
      ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Camera shake
      if (t < GameState.camera.shakeTime) {
        const mag = GameState.camera.shakeMag;
        ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
      }

      // Layer 1: Atmospheric sky, volumetric sunbeams & distant cove headlands
      this.drawSkyAndBackdrop(ctx, t);

      // Layer 2: Cove seabed, shallow sand floor & submerged rock formations
      this.drawSeabedAndSubmergedRocks(ctx, t);

      // Layer 3: Water reflections (sun/moon path, lantern, cliffs, pier, barge)
      this.drawWaterReflections(ctx, t);

      // Layer 4: Rocky coastal boundaries, wet shelves, small tidepools & shoreline
      this.drawCoastalBoundaries(ctx, t);

      // Layer 5: Designated barge docking location & timber/masonry pier
      this.drawDockAndBerth(ctx, t);

      // Layer 6: Midground lock gates, barge, chain & dynamic translucent water
      this.drawObstaclesBack(ctx);
      this.drawBarge(ctx);
      this.drawChain(ctx);
      this.drawWater(ctx, t);
      this.drawObstaclesFront(ctx, t);
      this.drawCapstan(ctx);
      this.drawSteamAndSplashes(ctx);

      // Layer 7: Foreground rock silhouettes, atmospheric lighting & canvas HUD
      this.drawAtmosphericOverlay(ctx, t);
      this.drawCanvasHUD(ctx);

      ctx.restore();
    },

    drawSkyAndBackdrop(ctx, t) {
      // Twilight-to-dawn sheltered cove sky
      const sky = ctx.createLinearGradient(0, 0, 0, GameState.water.baseY + 25);
      sky.addColorStop(0, '#071426');
      sky.addColorStop(0.45, '#112c46');
      sky.addColorStop(0.78, '#1e4a63');
      sky.addColorStop(1, '#3b6a72');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Warm horizon sun/moon atmospheric glow over cove opening
      const sunX = 720;
      const sunY = 235;
      const sunGlow = ctx.createRadialGradient(sunX, sunY, 14, sunX, sunY, 270);
      sunGlow.addColorStop(0, 'rgba(253, 230, 138, 0.45)');
      sunGlow.addColorStop(0.32, 'rgba(245, 158, 11, 0.18)');
      sunGlow.addColorStop(0.7, 'rgba(56, 189, 248, 0.08)');
      sunGlow.addColorStop(1, 'rgba(16, 44, 70, 0)');
      ctx.fillStyle = sunGlow;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, GameState.water.baseY + 40);

      // Soft celestial disc peeking above the distant headland
      ctx.fillStyle = 'rgba(254, 243, 199, 0.85)';
      ctx.beginPath();
      ctx.arc(sunX, sunY - 45, 22, 0, Math.PI * 2);
      ctx.fill();

      // Volumetric diagonal light shafts across the cove
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const bx = 540 + i * 115 + Math.sin(t * 0.25 + i) * 8;
        const beamGrad = ctx.createLinearGradient(bx + 80, 70, bx - 90, GameState.water.baseY + 30);
        beamGrad.addColorStop(0, 'rgba(253, 230, 138, 0.09)');
        beamGrad.addColorStop(1, 'rgba(253, 230, 138, 0)');
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(bx + 60, 40);
        ctx.lineTo(bx + 125, 40);
        ctx.lineTo(bx - 40, GameState.water.baseY + 35);
        ctx.lineTo(bx - 125, GameState.water.baseY + 35);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Far misty cove cliffs (depth layer 1)
      ctx.fillStyle = '#143047';
      ctx.beginPath();
      ctx.moveTo(0, 390);
      ctx.lineTo(0, 210);
      ctx.lineTo(95, 195);
      ctx.lineTo(185, 235);
      ctx.lineTo(270, 275);
      ctx.lineTo(395, 325);
      ctx.lineTo(520, 345);
      ctx.lineTo(645, 340);
      ctx.lineTo(775, 295);
      ctx.lineTo(875, 240);
      ctx.lineTo(960, 215);
      ctx.lineTo(960, 390);
      ctx.closePath();
      ctx.fill();

      // Distant sea stack & lighthouse silhouette on outer cove point
      ctx.fillStyle = '#0e2236';
      ctx.beginPath();
      ctx.moveTo(790, 355);
      ctx.lineTo(815, 250);
      ctx.lineTo(860, 225);
      ctx.lineTo(960, 195);
      ctx.lineTo(960, 390);
      ctx.lineTo(770, 390);
      ctx.closePath();
      ctx.fill();

      // Tiny cove beacon light on distant bluff
      const beaconPulse = 0.65 + 0.35 * Math.sin(t * 2.4);
      ctx.fillStyle = `rgba(251, 191, 36, ${0.4 * beaconPulse})`;
      ctx.beginPath();
      ctx.arc(858, 220, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(858, 220, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Soft atmospheric cove mist hugging the distant waterline
      const mistGrad = ctx.createLinearGradient(0, 315, 0, 395);
      mistGrad.addColorStop(0, 'rgba(186, 230, 253, 0)');
      mistGrad.addColorStop(1, 'rgba(186, 230, 253, 0.14)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(0, 315, LOGICAL_WIDTH, 80);

      // Gentle drifting seabirds
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)';
      ctx.lineWidth = 1.4;
      for (let i = 0; i < 3; i++) {
        const bx = ((520 + i * 48 + t * 10) % 720) + 140;
        const by = 128 + i * 16 + Math.sin(t * 2.2 + i) * 4;
        ctx.beginPath();
        ctx.moveTo(bx - 7, by + 2);
        ctx.quadraticCurveTo(bx - 3, by - 3, bx, by);
        ctx.quadraticCurveTo(bx + 3, by - 3, bx + 7, by + 2);
        ctx.stroke();
      }
    },

    drawSeabedAndSubmergedRocks(ctx, t) {
      // Shallow sandy-pebble cove floor visible beneath translucent water
      const bedGrad = ctx.createLinearGradient(0, 410, 0, LOGICAL_HEIGHT);
      bedGrad.addColorStop(0, '#134e5e');
      bedGrad.addColorStop(0.45, '#194552');
      bedGrad.addColorStop(1, '#1c2b36');
      ctx.fillStyle = bedGrad;
      ctx.fillRect(0, 380, LOGICAL_WIDTH, LOGICAL_HEIGHT - 380);

      // Sloping sandy shallow shelf
      ctx.fillStyle = '#2d4b52';
      ctx.beginPath();
      ctx.moveTo(0, 475);
      ctx.quadraticCurveTo(210, 505, 440, 520);
      ctx.quadraticCurveTo(700, 530, 960, 495);
      ctx.lineTo(960, LOGICAL_HEIGHT);
      ctx.lineTo(0, LOGICAL_HEIGHT);
      ctx.closePath();
      ctx.fill();

      // Lighter sand patches & shoreline pebbles on shallow bed
      ctx.fillStyle = 'rgba(167, 196, 181, 0.16)';
      ctx.beginPath();
      ctx.ellipse(310, 545, 130, 26, 0, 0, Math.PI * 2);
      ctx.ellipse(620, 558, 160, 24, 0, 0, Math.PI * 2);
      ctx.fill();

      // Submerged rock formations (layered background boulders beneath water)
      const formations = [
        { x: 245, y: 518, w: 68, h: 42, c: '#1b3544' },
        { x: 375, y: 535, w: 84, h: 48, c: '#162d3b' },
        { x: 515, y: 525, w: 74, h: 44, c: '#1a3644' },
        { x: 685, y: 536, w: 92, h: 52, c: '#152b38' },
        { x: 825, y: 505, w: 88, h: 56, c: '#1a3240' },
      ];
      for (const f of formations) {
        ctx.fillStyle = f.c;
        ctx.beginPath();
        ctx.moveTo(f.x - f.w, f.y + f.h);
        ctx.lineTo(f.x - f.w * 0.65, f.y - f.h * 0.2);
        ctx.lineTo(f.x - f.w * 0.15, f.y - f.h * 0.6);
        ctx.lineTo(f.x + f.w * 0.45, f.y - f.h * 0.35);
        ctx.lineTo(f.x + f.w, f.y + f.h);
        ctx.closePath();
        ctx.fill();

        // Top sunlit caustic edge on submerged rock
        ctx.strokeStyle = 'rgba(94, 234, 212, 0.18)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(f.x - f.w * 0.6, f.y - f.h * 0.18);
        ctx.lineTo(f.x - f.w * 0.15, f.y - f.h * 0.58);
        ctx.lineTo(f.x + f.w * 0.42, f.y - f.h * 0.34);
        ctx.stroke();

        // Swaying underwater kelp ribbons anchored to rock formation
        ctx.strokeStyle = 'rgba(20, 184, 166, 0.38)';
        ctx.lineWidth = 3;
        for (let k = -1; k <= 1; k += 2) {
          const kx = f.x + k * 22;
          const ky = f.y - f.h * 0.25;
          const sway = Math.sin(t * 1.9 + kx * 0.05) * 10;
          ctx.beginPath();
          ctx.moveTo(kx, ky);
          ctx.quadraticCurveTo(kx + sway, ky - 28, kx + sway * 1.2, ky - 52);
          ctx.stroke();
        }
      }

      // Shimmering underwater caustic ribbons
      ctx.save();
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.12)';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 7; i++) {
        const cx = 210 + i * 105 + Math.sin(t * 1.4 + i) * 18;
        const cy = 485 + (i % 2) * 32;
        ctx.beginPath();
        ctx.moveTo(cx - 28, cy);
        ctx.quadraticCurveTo(cx, cy - 8 + Math.cos(t * 2 + i) * 4, cx + 28, cy);
        ctx.stroke();
      }
      ctx.restore();
    },

    drawWaterReflections(ctx, t) {
      const baseY = GameState.water.baseY;
      const b = GameState.barge;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, baseY - 10, LOGICAL_WIDTH, LOGICAL_HEIGHT - baseY + 10);
      ctx.clip();

      // Sun/horizon shimmer column on the water
      for (let row = 0; row < 12; row++) {
        const ry = baseY + 10 + row * 12;
        const rw = 54 - row * 3 + Math.sin(t * 3 + row) * 10;
        const rx = 720 + Math.sin(t * 2.1 + row * 0.8) * 14;
        ctx.fillStyle = `rgba(253, 230, 138, ${0.18 - row * 0.012})`;
        ctx.fillRect(rx - rw * 0.5, ry, rw, 4);
      }

      // Warm pier lantern reflection on the water
      for (let row = 0; row < 9; row++) {
        const ry = baseY + 8 + row * 11;
        const rw = 26 - row * 1.6 + Math.cos(t * 3.4 + row) * 5;
        const rx = 152 + Math.sin(t * 2.8 + row) * 6;
        ctx.fillStyle = `rgba(251, 191, 36, ${0.22 - row * 0.02})`;
        ctx.fillRect(rx - rw * 0.5, ry, rw, 3.5);
      }

      // Inverted shimmering barge silhouette reflection
      ctx.save();
      ctx.translate(b.x, baseY + (baseY - b.y) + 26);
      ctx.scale(1, -0.58);
      ctx.rotate(-b.angle);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.fillRect(-b.width * 0.48, -b.height * 0.5, b.width * 0.96, b.height);
      ctx.restore();

      ctx.restore();
    },

    drawCoastalBoundaries(ctx, t) {
      // --- LEFT ROCKY COVE BOUNDARY & TIDEPOOL SHELF ---
      const leftCliffGrad = ctx.createLinearGradient(0, 260, 195, 595);
      leftCliffGrad.addColorStop(0, '#3a4959');
      leftCliffGrad.addColorStop(0.55, '#263342');
      leftCliffGrad.addColorStop(1, '#141e29');
      ctx.fillStyle = leftCliffGrad;
      ctx.beginPath();
      ctx.moveTo(0, 255);
      ctx.lineTo(54, 268);
      ctx.lineTo(95, 296);
      ctx.lineTo(148, 326);
      ctx.lineTo(175, 362);
      ctx.lineTo(188, 412);
      ctx.lineTo(196, 488);
      ctx.lineTo(176, 600);
      ctx.lineTo(0, 600);
      ctx.closePath();
      ctx.fill();

      // Rock facet highlights on upper dry rock
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.beginPath();
      ctx.moveTo(0, 255);
      ctx.lineTo(54, 268);
      ctx.lineTo(86, 305);
      ctx.lineTo(24, 324);
      ctx.lineTo(0, 310);
      ctx.closePath();
      ctx.fill();

      // Wet dark tidal sheen zone along waterline (y: 356..435)
      ctx.fillStyle = 'rgba(8, 22, 34, 0.56)';
      ctx.beginPath();
      ctx.moveTo(0, 365);
      ctx.lineTo(174, 362);
      ctx.lineTo(190, 422);
      ctx.lineTo(0, 430);
      ctx.closePath();
      ctx.fill();

      // Specular wet surface highlights near lapping water
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(14, 376);
      ctx.lineTo(70, 374);
      ctx.moveTo(128, 370);
      ctx.lineTo(172, 378);
      ctx.stroke();

      // Small Rocky Tidepools carved into the left stepped shelf
      this.drawTidepool(ctx, 56, 362, 30, 10, t);
      this.drawTidepool(ctx, 118, 382, 24, 8, t + 1.2);

      // Shoreline moss/seaweed & pebbles on left shelf
      this.drawShorelineDetails(ctx, 28, 340, t);
      this.drawShorelineDetails(ctx, 96, 336, t + 0.8);

      // --- RIGHT ROCKY HEADLAND BOUNDARY & SHORELINE ---
      const rightGrad = ctx.createLinearGradient(835, 345, 960, 600);
      rightGrad.addColorStop(0, '#334152');
      rightGrad.addColorStop(0.55, '#202c3a');
      rightGrad.addColorStop(1, '#101923');
      ctx.fillStyle = rightGrad;
      ctx.beginPath();
      ctx.moveTo(960, 338);
      ctx.lineTo(908, 355);
      ctx.lineTo(874, 384);
      ctx.lineTo(848, 432);
      ctx.lineTo(836, 515);
      ctx.lineTo(842, 600);
      ctx.lineTo(960, 600);
      ctx.closePath();
      ctx.fill();

      // Wet tidal rock sheen on right cove wall
      ctx.fillStyle = 'rgba(8, 22, 34, 0.5)';
      ctx.beginPath();
      ctx.moveTo(960, 372);
      ctx.lineTo(886, 376);
      ctx.lineTo(852, 434);
      ctx.lineTo(960, 442);
      ctx.closePath();
      ctx.fill();

      // Small tidepool tucked into right rock shelf
      this.drawTidepool(ctx, 912, 392, 26, 8, t + 2.1);

      // Swaying sea grass tufts & barnacle dots on right shore
      this.drawShorelineDetails(ctx, 916, 355, t + 1.5);
    },

    drawTidepool(ctx, x, y, rx, ry, t) {
      ctx.save();
      // Recessed stone rim
      ctx.fillStyle = '#111b27';
      ctx.beginPath();
      ctx.ellipse(x, y, rx + 4, ry + 3, 0, 0, Math.PI * 2);
      ctx.fill();

      // Shimmering turquoise pool water
      const poolGrad = ctx.createRadialGradient(x - 4, y - 2, 2, x, y, rx);
      poolGrad.addColorStop(0, '#38bdf8');
      poolGrad.addColorStop(0.55, '#0e7490');
      poolGrad.addColorStop(1, '#083344');
      ctx.fillStyle = poolGrad;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tiny starfish / sea-anemone color speck & pebble inside pool
      ctx.fillStyle = '#fb7185';
      ctx.beginPath();
      ctx.arc(x - rx * 0.35, y + 1, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#94a3b8';
      ctx.beginPath();
      ctx.arc(x + rx * 0.28, y + 2, 2.4, 0, Math.PI * 2);
      ctx.fill();

      // Animated water ripple highlight on tidepool surface
      const shimmer = 0.4 + 0.45 * Math.sin(t * 2.8);
      ctx.strokeStyle = `rgba(224, 242, 254, ${shimmer})`;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(x - 2, y - 1, rx * 0.62, ry * 0.45, 0, Math.PI * 1.1, Math.PI * 1.85);
      ctx.stroke();
      ctx.restore();
    },

    drawShorelineDetails(ctx, x, y, t) {
      ctx.save();
      // Moss / algae patch
      ctx.fillStyle = 'rgba(52, 211, 153, 0.28)';
      ctx.beginPath();
      ctx.ellipse(x, y + 4, 14, 4, 0, 0, Math.PI * 2);
      ctx.fill();

      // Coastal grass blades swaying in cove breeze
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.6;
      for (let i = -2; i <= 2; i++) {
        const sway = Math.sin(t * 2.1 + i * 0.6) * 3.5;
        ctx.beginPath();
        ctx.moveTo(x + i * 4, y + 2);
        ctx.quadraticCurveTo(x + i * 4 + sway * 0.5, y - 8, x + i * 5 + sway, y - 15 - (i % 2) * 4);
        ctx.stroke();
      }

      // Coastal pebbles
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.arc(x + 16, y + 6, 3, 0, Math.PI * 2);
      ctx.arc(x + 22, y + 8, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },

    drawDockAndBerth(ctx, t) {
      const b = GameState.barge;

      // Timber & stone pier deck anchored to left coastal rock (x: 0..170)
      // Underwater wooden support pilings
      ctx.fillStyle = '#3e2a1d';
      for (const px of [36, 86, 134, 158]) {
        ctx.fillRect(px, 336, 11, 215);
        // Dark wet rot/tide mark near water level
        ctx.fillStyle = '#1f150f';
        ctx.fillRect(px, 368, 11, 56);
        ctx.fillStyle = '#3e2a1d';
      }

      // Cross-bracing pier beams
      ctx.strokeStyle = '#4a3222';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(41, 355);
      ctx.lineTo(138, 395);
      ctx.moveTo(138, 355);
      ctx.lineTo(41, 395);
      ctx.stroke();

      // Pier deck timber planking
      const deckGrad = ctx.createLinearGradient(0, 326, 0, 344);
      deckGrad.addColorStop(0, '#78553a');
      deckGrad.addColorStop(1, '#4b3322');
      ctx.fillStyle = deckGrad;
      ctx.fillRect(0, 326, 172, 16);

      // Dock coping edge & plank lines
      ctx.fillStyle = '#9c714e';
      ctx.fillRect(0, 325, 174, 4);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.lineWidth = 1;
      for (let px = 18; px < 170; px += 18) {
        ctx.beginPath();
        ctx.moveTo(px, 326);
        ctx.lineTo(px, 342);
        ctx.stroke();
      }

      // Rubber dock bumper fenders along the berthing face (x = 166)
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(164, 344, 7, 26);
      ctx.fillRect(164, 378, 7, 24);

      // Pier Lantern Post casting warm amber cove light
      ctx.fillStyle = '#334155';
      ctx.fillRect(148, 266, 5, 60);
      ctx.fillRect(148, 266, 16, 4);
      const lx = 162;
      const ly = 276;
      const flicker = 0.85 + 0.15 * Math.sin(t * 7.5);
      const lanGlow = ctx.createRadialGradient(lx, ly, 2, lx, ly, 58);
      lanGlow.addColorStop(0, `rgba(253, 224, 71, ${0.5 * flicker})`);
      lanGlow.addColorStop(0.5, `rgba(245, 158, 11, ${0.18 * flicker})`);
      lanGlow.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = lanGlow;
      ctx.beginPath();
      ctx.arc(lx, ly, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // --- DESIGNATED BARGE DOCKING LOCATION ---
      const berthLeft = b.berthMinX - 48;
      const berthRight = b.berthMaxX + 48;
      const berthW = berthRight - berthLeft;
      const berthCenterX = (berthLeft + berthRight) * 0.5;
      const inBerth = b.x >= b.berthMinX && b.x <= b.berthMaxX;

      ctx.save();
      // Glowing water berth guide zone
      const zoneGrad = ctx.createLinearGradient(0, 290, 0, 396);
      zoneGrad.addColorStop(0, inBerth ? 'rgba(52, 211, 153, 0.22)' : 'rgba(56, 189, 248, 0.11)');
      zoneGrad.addColorStop(1, 'rgba(52, 211, 153, 0.02)');
      ctx.fillStyle = zoneGrad;
      ctx.fillRect(berthLeft, 290, berthW, 106);

      // Dashed berth frame
      ctx.strokeStyle = inBerth ? '#34d399' : 'rgba(125, 211, 252, 0.58)';
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(berthLeft, 290, berthW, 106);
      ctx.setLineDash([]);

      // Corner mooring marker stakes with beacon caps
      for (const sx of [berthLeft, berthRight]) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(sx - 2, 286, 4, 18);
        ctx.fillStyle = inBerth ? '#34d399' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(sx, 285, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = inBerth ? '#6ee7b7' : '#bae6fd';
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(inBerth ? '✓ DOCKING BERTH ALIGNED' : 'DESIGNATED DOCKING BERTH', berthCenterX, 280);

      // Docking hold progress gauge
      if (b.dockedTime > 0) {
        const pct = clamp(b.dockedTime / b.requiredDockTime, 0, 1);
        ctx.fillStyle = 'rgba(7, 16, 27, 0.85)';
        ctx.fillRect(berthCenterX - 54, 298, 108, 8);
        ctx.fillStyle = '#34d399';
        ctx.fillRect(berthCenterX - 54, 298, 108 * pct, 8);
      }
      ctx.restore();
    },

    drawObstaclesBack(ctx) {
      for (const obs of GameState.obstacles) {
        if (obs.type === 'gate') {
          // Lock gate steel frame
          ctx.fillStyle = '#1e293b';
          ctx.fillRect(obs.x - 16, 225, 32, 95);
          // Gate door
          const curY = obs.y - obs.gateLift;
          const gateGrad = ctx.createLinearGradient(obs.x - 11, curY, obs.x + 11, curY);
          gateGrad.addColorStop(0, '#475569');
          gateGrad.addColorStop(0.5, '#94a3b8');
          gateGrad.addColorStop(1, '#334155');
          ctx.fillStyle = gateGrad;
          ctx.fillRect(obs.x - obs.width * 0.5, curY, obs.width, obs.height);

          // Hazard stripes
          ctx.fillStyle = '#e0a94f';
          ctx.fillRect(obs.x - obs.width * 0.5, curY + obs.height - 14, obs.width, 6);
        }
      }
    },

    drawObstaclesFront(ctx, t) {
      for (const obs of GameState.obstacles) {
        if (obs.type === 'buoy') {
          ctx.save();
          ctx.translate(obs.x, obs.y);
          ctx.fillStyle = '#fb7185';
          ctx.beginPath();
          ctx.arc(0, 0, obs.radius, Math.PI, 0);
          ctx.lineTo(obs.radius * 0.7, obs.radius * 0.7);
          ctx.lineTo(-obs.radius * 0.7, obs.radius * 0.7);
          ctx.closePath();
          ctx.fill();

          // Buoy beacon light with glow
          const blink = 0.6 + 0.4 * Math.sin(t * 4 + obs.phase);
          ctx.fillStyle = `rgba(254, 240, 138, ${0.3 * blink})`;
          ctx.beginPath();
          ctx.arc(0, -obs.radius - 4, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fef08a';
          ctx.beginPath();
          ctx.arc(0, -obs.radius - 4, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else if (obs.type === 'reef') {
          ctx.save();
          ctx.translate(obs.x, obs.y);
          ctx.fillStyle = '#334155';
          ctx.beginPath();
          ctx.moveTo(-obs.radius, obs.radius * 0.8);
          ctx.lineTo(-obs.radius * 0.4, -obs.radius * 0.85);
          ctx.lineTo(obs.radius * 0.3, -obs.radius * 0.7);
          ctx.lineTo(obs.radius, obs.radius * 0.8);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 2;
          ctx.stroke();

          // Wet highlight on reef crest
          ctx.strokeStyle = 'rgba(125, 211, 252, 0.45)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(-obs.radius * 0.35, -obs.radius * 0.82);
          ctx.lineTo(obs.radius * 0.28, -obs.radius * 0.68);
          ctx.stroke();
          ctx.restore();
        }
      }
    },

    drawBarge(ctx) {
      const b = GameState.barge;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle);

      const hw = b.width * 0.5;
      const hh = b.height * 0.5;

      // Cargo containers on deck
      ctx.fillStyle = '#8b5e3c';
      ctx.fillRect(-hw * 0.55, -hh - 18, 48, 22);
      ctx.fillStyle = '#a47148';
      ctx.fillRect(-hw * 0.55 + 54, -hh - 24, 52, 28);
      ctx.strokeStyle = '#4a321f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-hw * 0.55, -hh - 18, 48, 22);
      ctx.strokeRect(-hw * 0.55 + 54, -hh - 24, 52, 28);

      // Steel hull
      const hullGrad = ctx.createLinearGradient(0, -hh, 0, hh);
      hullGrad.addColorStop(0, '#475569');
      hullGrad.addColorStop(0.55, '#334155');
      hullGrad.addColorStop(1, '#1e293b');
      ctx.fillStyle = hullGrad;
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(hw, -hh);
      ctx.lineTo(hw - 16, hh);
      ctx.lineTo(-hw + 18, hh);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Brass waterline stripe
      ctx.fillStyle = '#c97f22';
      ctx.fillRect(-hw + 12, 2, b.width - 24, 6);

      // Bow mooring bollard
      ctx.fillStyle = '#e0a94f';
      ctx.beginPath();
      ctx.arc(-hw * 0.92, -10, 5.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    },

    drawChain(ctx) {
      const ch = GameState.chain;
      const nodes = GameState.capstans;

      // 1. Interconnecting relay chains & brass chain guides between capstan nodes
      for (const node of nodes) {
        if (node.linkedTo !== null && nodes[node.linkedTo]) {
          const target = nodes[node.linkedTo];
          const pA = { x: node.x + node.radius * 0.65, y: node.y + 4 };
          const pB = { x: target.x - target.radius * 0.72, y: target.y + 4 };
          const midX = (pA.x + pB.x) * 0.5;
          const midY = (pA.y + pB.y) * 0.5 + (node.brakeEngaged || target.brakeEngaged ? 3 : 7 - ch.tension * 5);

          const linkColor =
            node.visualState === 'overload' || target.visualState === 'overload'
              ? '#fb7185'
              : node.visualState === 'active' || target.visualState === 'active'
                ? '#7dd3fc'
                : '#64748b';

          ctx.save();
          ctx.strokeStyle = linkColor;
          ctx.lineWidth = 3;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.quadraticCurveTo(midX, midY, pB.x, pB.y);
          ctx.stroke();
          ctx.setLineDash([]);

          // Chain guide roller pulley halfway or at target entry
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#e0a94f';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(pB.x, pB.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // 2. Main haul chain from lead capstan (Node A) through pier chain guide to barge bow
      const links = ch.links;
      if (!links.length || ch.snapped) return;

      const strainColor =
        ch.tension > 0.78
          ? '#fb7185'
          : ch.tension > 0.45
            ? '#fbbf24'
            : '#94a3b8';

      ctx.save();
      ctx.strokeStyle = strainColor;
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(links[0].x, links[0].y);
      for (let i = 1; i < links.length; i++) {
        ctx.lineTo(links[i].x, links[i].y);
      }
      ctx.stroke();

      // Individual iron link ovals
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = strainColor;
      ctx.lineWidth = 1.6;
      for (let i = 1; i < links.length - 1; i += 2) {
        ctx.beginPath();
        ctx.arc(links[i].x, links[i].y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    },

    drawWater(ctx, t) {
      const w = GameState.water;
      const nodes = w.nodes;
      const n = nodes.length;
      const spacing = LOGICAL_WIDTH / (n - 1);

      ctx.save();
      // Translucent shallow cove water revealing submerged seabed & rock formations
      const waterGrad = ctx.createLinearGradient(0, w.baseY - 18, 0, LOGICAL_HEIGHT);
      waterGrad.addColorStop(0, 'rgba(34, 178, 190, 0.42)');
      waterGrad.addColorStop(0.35, 'rgba(14, 116, 144, 0.56)');
      waterGrad.addColorStop(1, 'rgba(7, 36, 56, 0.76)');

      ctx.fillStyle = waterGrad;
      ctx.beginPath();
      ctx.moveTo(0, LOGICAL_HEIGHT);
      ctx.lineTo(0, nodes[0].y);
      for (let i = 0; i < n - 1; i++) {
        const xMid = (i + 0.5) * spacing;
        const yMid = (nodes[i].y + nodes[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(i * spacing, nodes[i].y, xMid, yMid);
      }
      ctx.lineTo(LOGICAL_WIDTH, nodes[n - 1].y);
      ctx.lineTo(LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.closePath();
      ctx.fill();

      // Luminous surface foam crest
      ctx.strokeStyle = 'rgba(165, 243, 252, 0.76)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, nodes[0].y);
      for (let i = 0; i < n - 1; i++) {
        const xMid = (i + 0.5) * spacing;
        const yMid = (nodes[i].y + nodes[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(i * spacing, nodes[i].y, xMid, yMid);
      }
      ctx.lineTo(LOGICAL_WIDTH, nodes[n - 1].y);
      ctx.stroke();

      // Shoreline foam laps against left & right coastal shelves
      const foamAlpha = 0.35 + 0.25 * Math.sin(t * 2.5);
      ctx.strokeStyle = `rgba(224, 242, 254, ${foamAlpha})`;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(168, WaterSystem.getSurfaceY(170));
      ctx.quadraticCurveTo(192, WaterSystem.getSurfaceY(190) + 3, 214, WaterSystem.getSurfaceY(214));
      ctx.moveTo(855, WaterSystem.getSurfaceY(855));
      ctx.quadraticCurveTo(880, WaterSystem.getSurfaceY(880) + 2, 902, WaterSystem.getSurfaceY(902));
      ctx.stroke();
      ctx.restore();
    },

    drawCapstan(ctx) {
      const nodes = GameState.capstans.length ? GameState.capstans : [GameState.capstan];
      const t = GameState.elapsedTime;
      for (let i = 0; i < nodes.length; i++) {
        this.drawCapstanNode(ctx, nodes[i], i === GameState.selectedCapstanIndex, t);
      }
    },

    drawCapstanNode(ctx, cap, isSelected, t) {
      const r = cap.radius;
      const vState = cap.visualState || (isSelected ? 'selected' : 'inactive');
      const isOverload = vState === 'overload';
      const isSpinning = Math.abs(cap.angularVelocity) > 0.22;

      ctx.save();
      ctx.translate(cap.x, cap.y);

      // 1. State Aura / Selection Reticle
      if (isOverload) {
        const pulse = 0.45 + 0.55 * Math.sin(t * 10);
        ctx.save();
        ctx.fillStyle = `rgba(251, 113, 133, ${0.26 * pulse})`;
        ctx.beginPath();
        ctx.arc(0, 0, r + 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fb7185';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, r + 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (isSelected) {
        ctx.save();
        ctx.rotate(t * 0.9);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (isSpinning) {
        ctx.save();
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.7)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 11, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Wooden Structure (Oak Cribbing Platform & Angled Struts)
      const baseW = r * 2.15;
      ctx.fillStyle = '#5c3c24';
      ctx.fillRect(-baseW * 0.5, r * 0.42, baseW, 11);
      ctx.strokeStyle = '#2d1c10';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(-baseW * 0.5, r * 0.42, baseW, 11);

      // Angled wooden A-frame supports
      ctx.strokeStyle = '#734b2e';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(-baseW * 0.4, r * 0.42);
      ctx.lineTo(-r * 0.45, -2);
      ctx.moveTo(baseW * 0.4, r * 0.42);
      ctx.lineTo(r * 0.45, -2);
      ctx.stroke();

      // 3. Metal Supports (Cast-Iron Collar & Side Valve Housing)
      ctx.fillStyle = '#334155';
      ctx.fillRect(-r - 12, -14, 12, 26); // pressure relief housing
      ctx.fillStyle = isOverload ? '#fb7185' : isSelected ? '#e0a94f' : '#64748b';
      ctx.fillRect(-r - 15, -18, 18, 6); // valve cap

      // Metal mounting flange plates under drum
      ctx.fillStyle = '#475569';
      ctx.fillRect(-r * 0.72, r * 0.25, r * 1.44, 7);

      // 4. Bolts on Wooden Frame & Metal Brackets
      ctx.fillStyle = '#cbd5e1';
      for (const [bx, by] of [
        [-baseW * 0.42, r * 0.42 + 5.5],
        [baseW * 0.42, r * 0.42 + 5.5],
        [-r * 0.56, r * 0.25 + 3.5],
        [r * 0.56, r * 0.25 + 3.5],
      ]) {
        ctx.beginPath();
        ctx.arc(bx, by, 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // 5. Anchor Attachment Point & Chain Guide Fairlead (Seaward Side)
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#e0a94f';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(r + 4, 6, 5.5, 0, Math.PI * 2); // anchor shackle ring
      ctx.fill();
      ctx.stroke();

      // Brass chain guide chock rollers
      ctx.fillStyle = '#e0a94f';
      ctx.beginPath();
      ctx.arc(r + 1, -2, 2.6, 0, Math.PI * 2);
      ctx.arc(r + 1, 13, 2.6, 0, Math.PI * 2);
      ctx.fill();

      // 6. Rotating Drum & Mechanical Wooden Handles
      ctx.save();
      ctx.rotate(cap.angle);

      // 6 Wooden Handspikes (Mechanical Handles)
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI * 2 * i) / 6;
        ctx.save();
        ctx.rotate(a);
        // Iron socket
        ctx.fillStyle = '#475569';
        ctx.fillRect(r * 0.55, -3, r * 0.48, 6);
        // Tapered wooden handle bar
        ctx.fillStyle = vState === 'inactive' ? '#7c583c' : '#a47148';
        ctx.fillRect(r * 0.85, -2.5, r * 0.52, 5);
        // Brass handle tip
        ctx.fillStyle = '#e0a94f';
        ctx.beginPath();
        ctx.arc(r * 1.38, 0, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Outer Drum Rim
      const rimColor = isOverload
        ? '#fb7185'
        : isSelected
          ? '#38bdf8'
          : isSpinning
            ? '#34d399'
            : '#64748b';

      ctx.fillStyle = vState === 'inactive' ? '#1e293b' : '#2c3d52';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rimColor;
      ctx.lineWidth = isSelected || isOverload ? 3.2 : 2.2;
      ctx.stroke();

      // Fluted Drum Ribs (makes rotational animation crisp & tactile)
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI * 2 * i) / 8;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (r * 0.44), Math.sin(a) * (r * 0.44));
        ctx.lineTo(Math.cos(a) * (r * 0.9), Math.sin(a) * (r * 0.9));
        ctx.stroke();
      }

      // Inner Brass Hub & Flange Bolts
      ctx.fillStyle = isOverload ? '#fca5a5' : isSelected ? '#e0a94f' : '#94a3b8';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      for (let i = 0; i < 4; i++) {
        const a = (Math.PI * 2 * i) / 4;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (r * 0.25), Math.sin(a) * (r * 0.25), 1.7, 0, Math.PI * 2);
        ctx.fill();
      }

      // Center axle cap
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 7. Per-Node Pressure Micro-Arc & Status Badge
      if (cap.pressure > 3) {
        ctx.strokeStyle = isOverload ? '#fb7185' : cap.pressure > 50 ? '#fbbf24' : '#38bdf8';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, r + 6, -Math.PI * 0.5, -Math.PI * 0.5 + (Math.PI * 2 * cap.pressure) / 100);
        ctx.stroke();
      }

      // Brake pawl indicator dot
      ctx.fillStyle = cap.brakeEngaged ? '#fb7185' : '#475569';
      ctx.beginPath();
      ctx.arc(r * 0.72, -r * 0.72, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Clear state label above node
      const badgeText = isOverload
        ? `${cap.id}: OVERLOAD`
        : cap.brakeEngaged
          ? `${cap.id}: BRAKE`
          : isSelected
            ? `${cap.id}: SELECTED`
            : isSpinning
              ? `${cap.id}: ACTIVE`
              : `${cap.id}: IDLE`;
      ctx.fillStyle = isOverload
        ? '#fda4af'
        : isSelected
          ? '#7dd3fc'
          : isSpinning
            ? '#6ee7b7'
            : '#94a3b8';
      ctx.font = '800 9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(badgeText, 0, -r - 17);

      ctx.restore();
    },

    drawSteamAndSplashes(ctx) {
      // Water splashes
      ctx.fillStyle = 'rgba(186, 230, 253, 0.8)';
      for (const s of GameState.water.splashes) {
        const a = 1 - s.life / s.maxLife;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Pressure vent steam
      for (const st of GameState.pressure.steamParticles) {
        const a = (1 - st.life / st.maxLife) * 0.55;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },

    drawAtmosphericOverlay(ctx) {
      // Foreground dark coastal rock silhouettes at bottom corners for framing depth
      ctx.fillStyle = '#09121c';
      ctx.beginPath();
      ctx.moveTo(0, 600);
      ctx.lineTo(0, 540);
      ctx.lineTo(48, 558);
      ctx.lineTo(86, 600);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(960, 600);
      ctx.lineTo(960, 534);
      ctx.lineTo(906, 556);
      ctx.lineTo(868, 600);
      ctx.closePath();
      ctx.fill();

      // Subtle atmospheric cove vignette
      const vig = ctx.createRadialGradient(
        LOGICAL_WIDTH * 0.5,
        LOGICAL_HEIGHT * 0.46,
        LOGICAL_WIDTH * 0.28,
        LOGICAL_WIDTH * 0.5,
        LOGICAL_HEIGHT * 0.5,
        LOGICAL_WIDTH * 0.72
      );
      vig.addColorStop(0, 'rgba(6, 14, 24, 0)');
      vig.addColorStop(1, 'rgba(4, 9, 16, 0.34)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
    },

    drawCanvasHUD(ctx) {
      const pr = GameState.pressure;
      const ch = GameState.chain;
      const b = GameState.barge;
      const lvl = LevelSystem.getCurrentLevel();

      // Top-left level banner
      ctx.save();
      ctx.fillStyle = 'rgba(7, 16, 27, 0.65)';
      ctx.fillRect(16, 14, 290, 44);
      ctx.strokeStyle = 'rgba(148, 184, 218, 0.2)';
      ctx.strokeRect(16, 14, 290, 44);

      ctx.fillStyle = '#e0a94f';
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.fillText(`SHIFT ${lvl.id} • ${lvl.name.toUpperCase()}`, 28, 32);

      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 11px system-ui, sans-serif';
      const currentKnots = Math.abs(WaterSystem.getEffectiveCurrent(GameState.elapsedTime)).toFixed(0);
      ctx.fillText(`Tide Current: ${currentKnots} kt   •   Hull: ${b.hullIntegrity}%`, 28, 49);

      // Top-right Pressure & Chain Tension Gauges
      const gx = LOGICAL_WIDTH - 246;
      ctx.fillStyle = 'rgba(7, 16, 27, 0.65)';
      ctx.fillRect(gx, 14, 230, 54);
      ctx.strokeStyle = 'rgba(148, 184, 218, 0.2)';
      ctx.strokeRect(gx, 14, 230, 54);

      // Pressure bar
      ctx.fillStyle = '#94adc8';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillText(`PRESSURE ${Math.round(pr.value)}%`, gx + 12, 30);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(gx + 106, 22, 112, 9);
      ctx.fillStyle = pr.value > 80 ? '#fb7185' : pr.value > 55 ? '#fbbf24' : '#38bdf8';
      ctx.fillRect(gx + 106, 22, 112 * (pr.value / 100), 9);

      // Chain tension bar
      ctx.fillStyle = '#94adc8';
      ctx.fillText(`TENSION ${Math.round(ch.tension * 100)}%`, gx + 12, 53);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(gx + 106, 45, 112, 9);
      ctx.fillStyle = ch.tension > 0.78 ? '#fb7185' : '#34d399';
      ctx.fillRect(gx + 106, 45, 112 * ch.tension, 9);

      ctx.restore();
    },
  };

  // =========================================================================
  // 12. Animated Ocean Menu Background System
  // =========================================================================
  const MenuOceanSystem = {
    canvas: null,
    ctx: null,
    width: 1200,
    height: 750,
    active: true,
    ripples: [],
    stars: [],

    init(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      for (let i = 0; i < 48; i++) {
        this.stars.push({
          nx: Math.random(),
          ny: Math.random() * 0.42,
          r: 0.8 + Math.random() * 1.8,
          phase: Math.random() * Math.PI * 2,
        });
      }
      this.resize();
      window.addEventListener('resize', () => {
        if (this.active) this.resize();
      });

      this.canvas.addEventListener('pointerdown', (e) => {
        if (!this.active) return;
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        this.ripples.push({ x, y, r: 6, life: 0, maxLife: 1.1 });
        SoundSystem.splash();
      });
    },

    resize() {
      const w = Math.max(320, window.innerWidth || 1200);
      const h = Math.max(480, window.innerHeight || 750);
      const dpr = window.devicePixelRatio || 1;
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.width = w;
      this.height = h;
    },

    setActive(flag) {
      this.active = flag;
      if (flag) this.resize();
    },

    update(dt) {
      if (!this.active) return;
      for (let i = this.ripples.length - 1; i >= 0; i--) {
        const rp = this.ripples[i];
        rp.life += dt;
        rp.r += 72 * dt;
        if (rp.life >= rp.maxLife) this.ripples.splice(i, 1);
      }
    },

    render(t) {
      if (!this.active || !this.ctx) return;
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const horizonY = h * 0.48;

      // Sky gradient
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 20);
      sky.addColorStop(0, '#050d1a');
      sky.addColorStop(0.55, '#0f2740');
      sky.addColorStop(1, '#1d4b64');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      // Stars
      for (const s of this.stars) {
        const alpha = 0.35 + 0.55 * Math.sin(t * 1.8 + s.phase);
        ctx.fillStyle = `rgba(224, 242, 254, ${alpha})`;
        ctx.beginPath();
        ctx.arc(s.nx * w, s.ny * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Moon & warm coastal horizon glow
      const mx = w * 0.78;
      const my = h * 0.23;
      const aura = ctx.createRadialGradient(mx, my, 10, mx, my, 210);
      aura.addColorStop(0, 'rgba(254, 243, 199, 0.42)');
      aura.addColorStop(0.45, 'rgba(224, 169, 79, 0.16)');
      aura.addColorStop(1, 'rgba(15, 39, 64, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(mx, my, 210, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(mx, my, 24, 0, Math.PI * 2);
      ctx.fill();

      // Distant headland silhouette
      ctx.fillStyle = '#0c1f33';
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(w * 0.18, horizonY - 46);
      ctx.lineTo(w * 0.36, horizonY - 12);
      ctx.lineTo(w * 0.65, horizonY - 8);
      ctx.lineTo(w * 0.85, horizonY - 52);
      ctx.lineTo(w, horizonY - 24);
      ctx.lineTo(w, horizonY + 12);
      ctx.lineTo(0, horizonY + 12);
      ctx.closePath();
      ctx.fill();

      // Ocean base
      const sea = ctx.createLinearGradient(0, horizonY, 0, h);
      sea.addColorStop(0, '#0f566e');
      sea.addColorStop(0.45, '#09344b');
      sea.addColorStop(1, '#041321');
      ctx.fillStyle = sea;
      ctx.fillRect(0, horizonY, w, h - horizonY);

      // Moon reflection shimmer column on ocean
      for (let i = 0; i < 14; i++) {
        const ry = horizonY + 12 + i * ((h - horizonY) / 15);
        const rw = 64 - i * 2 + Math.sin(t * 2.5 + i) * 14;
        const rx = mx + Math.sin(t * 1.9 + i * 0.7) * 16;
        ctx.fillStyle = `rgba(253, 230, 138, ${0.2 - i * 0.011})`;
        ctx.fillRect(rx - rw * 0.5, ry, rw, 3.5);
      }

      // Layered animated ocean waves
      const waveConfigs = [
        { yOff: 12, amp: 8, freq: 0.012, speed: 1.2, fill: 'rgba(20, 118, 146, 0.35)', stroke: 'rgba(125, 211, 252, 0.25)' },
        { yOff: 58, amp: 12, freq: 0.009, speed: 1.65, fill: 'rgba(12, 82, 110, 0.48)', stroke: 'rgba(165, 243, 252, 0.35)' },
        { yOff: 118, amp: 16, freq: 0.007, speed: 2.1, fill: 'rgba(7, 46, 70, 0.65)', stroke: 'rgba(186, 230, 253, 0.45)' },
      ];
      for (const wc of waveConfigs) {
        const base = horizonY + wc.yOff;
        ctx.fillStyle = wc.fill;
        ctx.strokeStyle = wc.stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 24) {
          const y = base + Math.sin(x * wc.freq + t * wc.speed) * wc.amp + Math.cos(x * wc.freq * 1.7 - t * 0.9) * (wc.amp * 0.4);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Interactive click ripples on the menu ocean
      for (const rp of this.ripples) {
        const alpha = 1 - rp.life / rp.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha * 0.75;
        ctx.strokeStyle = '#7dd3fc';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rp.r, rp.r * 0.4, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    },
  };

  // =========================================================================
  // 13. Main Game Engine & UI Coordinator
  // =========================================================================
  const GameEngine = {
    canvas: null,
    ctx: null,
    lastTime: 0,

    init() {
      this.canvas = document.getElementById('game-canvas');
      this.canvas.width = LOGICAL_WIDTH;
      this.canvas.height = LOGICAL_HEIGHT;
      this.ctx = this.canvas.getContext('2d');

      // Menu DOM refs
      this.elIntroMenu = document.getElementById('intro-menu');
      this.elGameWrapper = document.getElementById('game-wrapper');
      this.elMenuLevelList = document.getElementById('menu-level-list');
      this.elMenuSelectedDesc = document.getElementById('menu-selected-desc');
      this.elMenuPlayLabel = document.getElementById('menu-play-label');
      this.elMenuSoundBtn = document.getElementById('menu-btn-sound');
      this.elMenuSoundIcon = document.getElementById('menu-sound-icon');
      this.elMenuSoundText = document.getElementById('menu-sound-text');
      this.elMenuVolume = document.getElementById('menu-volume');
      this.elInstructionsModal = document.getElementById('instructions-modal');

      // Gameplay DOM refs
      this.elLevel = document.getElementById('ui-level');
      this.elPressure = document.getElementById('ui-pressure');
      this.elScore = document.getElementById('ui-score');
      this.elBrakeBtn = document.getElementById('ctrl-brake');
      this.elSwitchLabel = document.getElementById('ctrl-switch-label');
      this.elSoundBtn = document.getElementById('btn-sound');

      this.elOverlay = document.getElementById('overlay-screen');
      this.elOverlayKicker = document.getElementById('overlay-kicker');
      this.elOverlayTitle = document.getElementById('overlay-title');
      this.elOverlayDesc = document.getElementById('overlay-desc');
      this.elOverlayMetrics = document.getElementById('overlay-metrics');
      this.btnOverlayPrimary = document.getElementById('btn-overlay-primary');
      this.btnOverlaySecondary = document.getElementById('btn-overlay-secondary');
      this.btnOverlayMenu = document.getElementById('btn-overlay-menu');

      // Menu button bindings
      document.getElementById('menu-btn-play').addEventListener('click', () => {
        this.launchSelectedLevel();
      });

      document.getElementById('menu-btn-instructions').addEventListener('click', () => {
        this.openInstructions();
      });

      document.getElementById('btn-close-instructions').addEventListener('click', () => {
        this.closeInstructions();
      });

      document.getElementById('btn-inst-back').addEventListener('click', () => {
        this.closeInstructions();
      });

      document.getElementById('btn-inst-play').addEventListener('click', () => {
        this.closeInstructions();
        this.launchSelectedLevel();
      });

      document.getElementById('menu-btn-restart').addEventListener('click', () => {
        GameState.score = 0;
        GameState.selectedLevelIndex = 0;
        this.renderLevelSelector();
        this.launchSelectedLevel();
      });

      this.elMenuSoundBtn.addEventListener('click', () => this.toggleMute());
      this.elMenuVolume.addEventListener('input', (e) => {
        GameState.sound.volume = clamp(Number(e.target.value) / 100, 0, 1);
        if (GameState.sound.volume > 0 && GameState.sound.muted) {
          GameState.sound.muted = false;
        }
        this.syncSoundUI();
      });

      // In-game button bindings
      document.getElementById('btn-menu').addEventListener('click', () => this.returnToMenu());
      this.btnOverlayMenu.addEventListener('click', () => this.returnToMenu());
      document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-restart').addEventListener('click', () => this.restartLevel());
      this.elSoundBtn.addEventListener('click', () => this.toggleMute());

      MenuOceanSystem.init(document.getElementById('menu-ocean-canvas'));
      InputSystem.init(this.canvas);
      LevelSystem.loadLevel(0);
      this.renderLevelSelector();
      this.syncSoundUI();
      this.showMenuImmediate();

      this.lastTime = performance.now();
      requestAnimationFrame((t) => this.loop(t));
    },

    renderLevelSelector() {
      this.elMenuLevelList.innerHTML = '';
      LevelSystem.levels.forEach((lvl, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const cleared = Boolean(GameState.clearedLevels[lvl.id]);
        btn.className = 'level-pill' + (idx === GameState.selectedLevelIndex ? ' selected' : '');
        btn.innerHTML = `
          <span class="level-pill-num">SHIFT ${lvl.id} ${cleared ? '✓' : ''}</span>
          <span class="level-pill-name">${lvl.name}</span>
        `;
        btn.addEventListener('click', () => {
          GameState.selectedLevelIndex = idx;
          SoundSystem.ratchetClick(1.2);
          this.renderLevelSelector();
        });
        this.elMenuLevelList.appendChild(btn);
      });

      const sel = LevelSystem.levels[GameState.selectedLevelIndex] || LevelSystem.levels[0];
      this.elMenuSelectedDesc.textContent = `Shift ${sel.id}: ${sel.name}`;
      this.elMenuPlayLabel.textContent = `PLAY SHIFT ${sel.id}`;
    },

    openInstructions() {
      SoundSystem.ratchetClick(1.1);
      this.elInstructionsModal.classList.remove('hidden');
    },

    closeInstructions() {
      this.elInstructionsModal.classList.add('hidden');
    },

    showMenuImmediate() {
      GameState.status = 'title';
      this.elIntroMenu.classList.remove('view-hidden');
      this.elGameWrapper.classList.add('view-hidden');
      MenuOceanSystem.setActive(true);
    },

    returnToMenu() {
      this.elOverlay.classList.add('hidden');
      GameState.status = 'title';
      this.renderLevelSelector();
      this.elGameWrapper.classList.add('view-hidden');
      this.elIntroMenu.classList.remove('view-hidden');
      MenuOceanSystem.setActive(true);
    },

    launchSelectedLevel() {
      SoundSystem.ensureContext();
      SoundSystem.brakeToggle(false);
      LevelSystem.loadLevel(GameState.selectedLevelIndex);
      this.elOverlay.classList.add('hidden');
      this.elIntroMenu.classList.add('view-hidden');
      this.elGameWrapper.classList.remove('view-hidden');
      MenuOceanSystem.setActive(false);
      GameState.status = 'playing';
      this.syncHUD();
    },

    startGame() {
      GameState.score = 0;
      GameState.selectedLevelIndex = 0;
      this.launchSelectedLevel();
    },

    restartLevel() {
      LevelSystem.loadLevel(GameState.levelIndex);
      GameState.status = 'playing';
      this.elOverlay.classList.add('hidden');
      this.syncHUD();
    },

    nextLevel() {
      if (GameState.levelIndex + 1 < LevelSystem.levels.length) {
        GameState.selectedLevelIndex = GameState.levelIndex + 1;
        LevelSystem.loadLevel(GameState.levelIndex + 1);
        GameState.status = 'playing';
        this.elOverlay.classList.add('hidden');
      } else {
        this.startGame();
      }
      this.syncHUD();
    },

    togglePause() {
      if (GameState.status === 'playing') {
        GameState.status = 'paused';
        this.showOverlay(
          'SHIFT PAUSED',
          'CAPSTAN SECURED',
          'Take a breather or resume hauling when ready.',
          'RESUME',
          () => {
            GameState.status = 'playing';
            this.elOverlay.classList.add('hidden');
          },
          'RESTART SHIFT',
          () => this.restartLevel()
        );
      } else if (GameState.status === 'paused') {
        GameState.status = 'playing';
        this.elOverlay.classList.add('hidden');
      }
    },

    toggleMute() {
      GameState.sound.muted = !GameState.sound.muted;
      this.syncSoundUI();
      if (!GameState.sound.muted) {
        SoundSystem.brakeToggle(false);
      }
    },

    syncSoundUI() {
      const icon = GameState.sound.muted ? '🔇' : '🔊';
      this.elSoundBtn.textContent = icon;
      this.elMenuSoundIcon.textContent = icon;
      this.elMenuSoundText.textContent = GameState.sound.muted ? 'Sound: OFF' : 'Sound: ON';
      this.elMenuSoundBtn.classList.toggle('muted', GameState.sound.muted);
      this.elMenuVolume.value = String(Math.round(GameState.sound.volume * 100));
    },

    triggerLevelClear() {
      const hullBonus = GameState.barge.hullIntegrity * 3;
      const timeBonus = Math.max(0, Math.round(180 - GameState.levelTime * 3));
      GameState.score += 250 + hullBonus + timeBonus;
      const lvl = LevelSystem.getCurrentLevel();
      GameState.clearedLevels[lvl.id] = true;
      SoundSystem.levelClear();

      const isFinal = GameState.levelIndex === LevelSystem.levels.length - 1;
      GameState.status = isFinal ? 'victory' : 'level_clear';

      this.showOverlay(
        isFinal ? 'ALL SHIFTS COMPLETE' : `SHIFT ${GameState.levelIndex + 1} COMPLETE`,
        isFinal ? 'MASTER HARBORMAN' : 'BARGE SECURED',
        isFinal
          ? 'You safely berthed every vessel through tempest swells and lock surges!'
          : 'Vessel moored inside the berth zone. Prepare for the next harbor shift.',
        isFinal ? 'PLAY AGAIN' : `NEXT SHIFT (${GameState.levelIndex + 2})`,
        () => (isFinal ? this.startGame() : this.nextLevel()),
        'REPLAY SHIFT',
        () => this.restartLevel(),
        [
          { label: 'SCORE', val: GameState.score },
          { label: 'HULL', val: `${GameState.barge.hullIntegrity}%` },
          { label: 'TIME', val: `${GameState.levelTime.toFixed(1)}s` },
        ]
      );
      this.syncHUD();
    },

    triggerGameOver() {
      GameState.status = 'game_over';
      SoundSystem.gameOver();
      this.showOverlay(
        'SHIFT FAILED',
        'MOORING LOST',
        GameState.failReason || 'The barge could not be safely moored.',
        'RETRY SHIFT',
        () => this.restartLevel(),
        'NEW CAMPAIGN',
        () => this.startGame(),
        [
          { label: 'SCORE', val: GameState.score },
          { label: 'SHIFT', val: `${GameState.levelIndex + 1}/${LevelSystem.levels.length}` },
        ]
      );
      this.syncHUD();
    },

    showOverlay(kicker, title, desc, primaryText, primaryFn, secondaryText = null, secondaryFn = null, metrics = null) {
      this.elOverlayKicker.textContent = kicker;
      this.elOverlayTitle.textContent = title;
      this.elOverlayDesc.textContent = desc;

      if (metrics && metrics.length) {
        this.elOverlayMetrics.innerHTML = metrics
          .map(
            (m) =>
              `<div class="metric-item"><span class="metric-label">${m.label}</span><span class="metric-val">${m.val}</span></div>`
          )
          .join('');
        this.elOverlayMetrics.classList.remove('hidden');
      } else {
        this.elOverlayMetrics.classList.add('hidden');
      }

      this.btnOverlayPrimary.textContent = primaryText;
      this.btnOverlayPrimary.onclick = primaryFn;

      if (secondaryText && secondaryFn) {
        this.btnOverlaySecondary.textContent = secondaryText;
        this.btnOverlaySecondary.onclick = secondaryFn;
        this.btnOverlaySecondary.classList.remove('hidden');
      } else {
        this.btnOverlaySecondary.classList.add('hidden');
      }

      this.elOverlay.classList.remove('hidden');
    },

    syncHUD() {
      this.elLevel.textContent = `${GameState.levelIndex + 1} / ${LevelSystem.levels.length}`;
      const pVal = Math.round(GameState.pressure.value);
      this.elPressure.textContent = `${pVal}%`;
      this.elPressure.className = 'chip-value' + (pVal >= 80 ? ' danger' : pVal >= 55 ? ' warn' : '');
      this.elScore.textContent = String(GameState.score);
      const sel = CapstanSystem.getSelected();
      this.elBrakeBtn.classList.toggle('engaged', Boolean(sel && sel.brakeEngaged));
      this.elBrakeBtn.setAttribute('aria-pressed', String(Boolean(sel && sel.brakeEngaged)));
      if (this.elSwitchLabel && GameState.capstans.length) {
        this.elSwitchLabel.innerHTML = `NODE ${sel.id} (${GameState.selectedCapstanIndex + 1}/${GameState.capstans.length}) <small>(Tab)</small>`;
      }
    },

    loop(now) {
      const dt = Math.min(0.033, (now - this.lastTime) / 1000);
      this.lastTime = now;
      GameState.elapsedTime += dt;

      if (GameState.status === 'title') {
        MenuOceanSystem.update(dt);
        MenuOceanSystem.render(GameState.elapsedTime);
      } else if (GameState.status === 'playing') {
        GameState.levelTime += dt;
        WaterSystem.update(dt, GameState.elapsedTime);
        CapstanSystem.update(dt);
        ChainSystem.update(dt);
        BargeSystem.update(dt, GameState.elapsedTime);
        PressureSystem.update(dt);
        PhysicsSystem.update(dt, GameState.elapsedTime);

        if (GameState.barge.dockedTime >= GameState.barge.requiredDockTime) {
          this.triggerLevelClear();
        }
        this.syncHUD();
        Renderer.render(this.ctx);
      } else {
        // Keep ambient harbor waves gently moving behind pause/end overlays
        WaterSystem.update(dt, GameState.elapsedTime);
        ChainSystem.update(dt);
        Renderer.render(this.ctx);
      }

      requestAnimationFrame((t) => this.loop(t));
    },
  };

  // Expose modular systems cleanly on window for debugging & future phase extensions
  window.HalyconCapston = {
    GameState,
    SoundSystem,
    LevelSystem,
    WaterSystem,
    CapstanSystem,
    ChainSystem,
    BargeSystem,
    PressureSystem,
    PhysicsSystem,
    InputSystem,
    Renderer,
    MenuOceanSystem,
    GameEngine,
  };

  window.addEventListener('DOMContentLoaded', () => {
    GameEngine.init();
  });
})();
