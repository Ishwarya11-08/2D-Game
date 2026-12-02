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
      x: 132,
      y: 316,
      radius: 42,
      angle: 0,
      angularVelocity: 0,
      brakeEngaged: false,
      ratchetAccumulator: 0,
    },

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
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(volume, now + 0.01);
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

      // Reset Capstan
      GameState.capstan.angle = 0;
      GameState.capstan.angularVelocity = 0;
      GameState.capstan.brakeEngaged = false;
      GameState.capstan.ratchetAccumulator = 0;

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
      const initialDist = Math.hypot(
        (GameState.barge.x - GameState.barge.width * 0.45) - GameState.capstan.x,
        (GameState.barge.y - 6) - GameState.capstan.y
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
  // 5. Capstan Machinery System
  // =========================================================================
  const CapstanSystem = {
    update(dt) {
      const cap = GameState.capstan;
      const inp = GameState.input;
      const chain = GameState.chain;

      if (inp.brakeToggleQueued) {
        inp.brakeToggleQueued = false;
        cap.brakeEngaged = !cap.brakeEngaged;
        SoundSystem.brakeToggle(cap.brakeEngaged);
      }

      let driveTorque = 0;
      if (!cap.brakeEngaged) {
        if (inp.haul) driveTorque -= 11.5; // wind chain in (counter-clockwise)
        if (inp.slack) driveTorque += 10.5; // pay out chain
      }

      // Direct circular drag on capstan wheel
      if (inp.pointerDown && inp.pointerOnCapstan && !cap.brakeEngaged) {
        const curAngle = Math.atan2(inp.pointerY - cap.y, inp.pointerX - cap.x);
        let dAngle = curAngle - inp.prevPointerAngle;
        while (dAngle > Math.PI) dAngle -= Math.PI * 2;
        while (dAngle < -Math.PI) dAngle += Math.PI * 2;
        inp.prevPointerAngle = curAngle;
        cap.angle += dAngle;
        chain.currentLength = clamp(
          chain.currentLength + dAngle * 24,
          chain.minLength,
          chain.maxLength
        );
        cap.angularVelocity = dAngle / Math.max(0.008, dt);
      } else {
        // Mechanical inertia + friction + back-pull under heavy chain tension
        const resistance = chain.tension * 5.2;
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
          chain.currentLength + deltaAngle * 26,
          chain.minLength,
          chain.maxLength
        );
      }

      // Ratchet audio click every ~28 degrees of rotation
      cap.ratchetAccumulator += Math.abs(cap.angularVelocity * dt);
      if (cap.ratchetAccumulator >= 0.48) {
        cap.ratchetAccumulator = 0;
        SoundSystem.ratchetClick(1 + chain.tension * 0.45);
      }
    },
  };

  // =========================================================================
  // 6. Chain System (Multi-link Catenary & Tension Constraint)
  // =========================================================================
  const ChainSystem = {
    getCapstanAttach() {
      return {
        x: GameState.capstan.x + 28,
        y: GameState.capstan.y + 8,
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
      const cap = GameState.capstan;

      if (pr.ventCooldown > 0) pr.ventCooldown = Math.max(0, pr.ventCooldown - dt);

      // Build pressure when hauling under load or holding heavy tension on brake
      const haulingLoad = inp.haul && !cap.brakeEngaged ? (0.45 + ch.tension * 1.1) : 0;
      const brakeStrain = cap.brakeEngaged ? ch.tension * 0.55 : 0;
      const build = (haulingLoad + brakeStrain) * lvl.pressureBuildRate;

      // Passive cooling when idle
      const cool = !inp.haul ? 12 : 3;
      pr.value = clamp(pr.value + (build - cool) * dt, 0, pr.max);

      // Active Pressure Vent
      if (inp.vent && pr.value > 2) {
        pr.value = Math.max(0, pr.value - 52 * dt);
        if (Math.random() < 0.45) {
          this.spawnSteam(cap.x - 36, cap.y - 26, 2);
        }
        if (pr.ventCooldown <= 0) {
          SoundSystem.ventSteam();
          pr.ventCooldown = 0.22;
        }
      }

      // Overpressure danger handling
      if (pr.value >= 99) {
        pr.overpressureTimer += dt;
        this.alarmTimer += dt;
        if (this.alarmTimer >= 0.28) {
          this.alarmTimer = 0;
          SoundSystem.alarmBeep();
          this.spawnSteam(cap.x - 36, cap.y - 26, 3);
        }
        if (pr.overpressureTimer >= pr.overpressureLimit) {
          ch.snapped = true;
          GameState.failReason = 'Boiler overpressure ruptured the main chain!';
          GameEngine.triggerGameOver();
        }
      } else {
        pr.overpressureTimer = Math.max(0, pr.overpressureTimer - dt * 1.4);
        if (pr.value >= 78) {
          this.alarmTimer += dt;
          if (this.alarmTimer >= 0.55) {
            this.alarmTimer = 0;
            SoundSystem.alarmBeep();
          }
        }
      }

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
        } else if ((e.key === 'p' || e.key === 'P') && !e.repeat) {
          GameEngine.togglePause();
        } else if ((e.key === 'r' || e.key === 'R') && !e.repeat) {
          if (GameState.status !== 'title') GameEngine.restartLevel();
        } else if ((e.key === 'm' || e.key === 'M') && !e.repeat) {
          GameEngine.toggleMute();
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

      // Direct pointer/touch cranking on the 960x600 canvas
      const onPointerDown = (clientX, clientY) => {
        if (GameState.status !== 'playing') return;
        const pt = this.toLogicalPoint(clientX, clientY);
        const cap = GameState.capstan;
        GameState.input.pointerDown = true;
        GameState.input.pointerX = pt.x;
        GameState.input.pointerY = pt.y;
        const dist = Math.hypot(pt.x - cap.x, pt.y - cap.y);
        if (dist <= cap.radius + 38) {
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
  // 11. Rendering System (Fixed 960x600 Logical Canvas)
  // =========================================================================
  const Renderer = {
    render(ctx) {
      ctx.save();
      ctx.clearRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Camera shake
      if (GameState.elapsedTime < GameState.camera.shakeTime) {
        const mag = GameState.camera.shakeMag;
        ctx.translate((Math.random() - 0.5) * mag * 2, (Math.random() - 0.5) * mag * 2);
      }

      this.drawSkyAndBackdrop(ctx);
      this.drawDockAndBerth(ctx);
      this.drawObstaclesBack(ctx);
      this.drawBarge(ctx);
      this.drawChain(ctx);
      this.drawWater(ctx);
      this.drawObstaclesFront(ctx);
      this.drawCapstan(ctx);
      this.drawSteamAndSplashes(ctx);
      this.drawCanvasHUD(ctx);

      ctx.restore();
    },

    drawSkyAndBackdrop(ctx) {
      const sky = ctx.createLinearGradient(0, 0, 0, GameState.water.baseY + 20);
      sky.addColorStop(0, '#071324');
      sky.addColorStop(0.55, '#10263f');
      sky.addColorStop(1, '#1a3b58');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);

      // Distant moon & harbor haze
      ctx.save();
      ctx.fillStyle = 'rgba(224, 242, 254, 0.14)';
      ctx.beginPath();
      ctx.arc(780, 108, 54, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e0f2fe';
      ctx.beginPath();
      ctx.arc(780, 108, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Distant port crane / warehouse silhouettes
      ctx.fillStyle = '#0c1d31';
      ctx.fillRect(280, 260, 75, 130);
      ctx.fillRect(380, 290, 95, 100);
      ctx.fillRect(640, 315, 65, 75);
      ctx.fillRect(830, 275, 85, 115);

      // Lighthouse silhouette on far right
      ctx.fillStyle = '#0e2238';
      ctx.beginPath();
      ctx.moveTo(895, 390);
      ctx.lineTo(906, 225);
      ctx.lineTo(924, 225);
      ctx.lineTo(935, 390);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.beginPath();
      ctx.arc(915, 222, 6, 0, Math.PI * 2);
      ctx.fill();
    },

    drawDockAndBerth(ctx) {
      const b = GameState.barge;
      // Masonry dock platform on the left
      const dockGrad = ctx.createLinearGradient(0, 325, 0, 600);
      dockGrad.addColorStop(0, '#2a394b');
      dockGrad.addColorStop(1, '#131d2a');
      ctx.fillStyle = dockGrad;
      ctx.fillRect(0, 336, 165, 264);

      // Dock coping stones
      ctx.fillStyle = '#42566e';
      ctx.fillRect(0, 330, 172, 14);

      // Dock pilings
      ctx.fillStyle = '#1b2634';
      for (let x = 22; x <= 145; x += 40) {
        ctx.fillRect(x, 344, 12, 256);
      }

      // Berth Target Zone highlight on water surface
      const berthW = b.berthMaxX - b.berthMinX;
      const inBerth = b.x >= b.berthMinX && b.x <= b.berthMaxX;
      ctx.save();
      ctx.fillStyle = inBerth ? 'rgba(52, 211, 153, 0.14)' : 'rgba(56, 189, 248, 0.08)';
      ctx.fillRect(b.berthMinX - 45, 290, berthW + 90, 105);

      ctx.strokeStyle = inBerth ? '#34d399' : 'rgba(56, 189, 248, 0.55)';
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(b.berthMinX - 45, 290, berthW + 90, 105);
      ctx.setLineDash([]);

      ctx.fillStyle = inBerth ? '#6ee7b7' : '#7dd3fc';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('BERTH ZONE', (b.berthMinX + b.berthMaxX) * 0.5, 282);

      // Dock progress bar when holding in berth
      if (b.dockedTime > 0) {
        const pct = clamp(b.dockedTime / b.requiredDockTime, 0, 1);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
        ctx.fillRect((b.berthMinX + b.berthMaxX) * 0.5 - 45, 300, 90, 7);
        ctx.fillStyle = '#34d399';
        ctx.fillRect((b.berthMinX + b.berthMaxX) * 0.5 - 45, 300, 90 * pct, 7);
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

    drawObstaclesFront(ctx) {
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

          // Buoy beacon light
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

      // Rust/brass waterline stripe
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

    drawWater(ctx) {
      const w = GameState.water;
      const nodes = w.nodes;
      const n = nodes.length;
      const spacing = LOGICAL_WIDTH / (n - 1);

      ctx.save();
      const waterGrad = ctx.createLinearGradient(0, w.baseY - 20, 0, LOGICAL_HEIGHT);
      waterGrad.addColorStop(0, 'rgba(14, 116, 144, 0.62)');
      waterGrad.addColorStop(0.35, 'rgba(12, 74, 110, 0.82)');
      waterGrad.addColorStop(1, 'rgba(6, 24, 44, 0.95)');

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
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, nodes[0].y);
      for (let i = 0; i < n - 1; i++) {
        const xMid = (i + 0.5) * spacing;
        const yMid = (nodes[i].y + nodes[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(i * spacing, nodes[i].y, xMid, yMid);
      }
      ctx.lineTo(LOGICAL_WIDTH, nodes[n - 1].y);
      ctx.stroke();
      ctx.restore();
    },

    drawCapstan(ctx) {
      const cap = GameState.capstan;
      const pr = GameState.pressure;

      ctx.save();
      ctx.translate(cap.x, cap.y);

      // Steam pipe & pressure relief valve on left of capstan
      ctx.fillStyle = '#334155';
      ctx.fillRect(-52, -26, 22, 46);
      ctx.fillStyle = pr.value > 75 ? '#fb7185' : '#e0a94f';
      ctx.fillRect(-56, -32, 30, 8);

      // Pedestal mount
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-26, 12, 52, 16);

      // Rotating capstan wheel & handspikes
      ctx.save();
      ctx.rotate(cap.angle);

      ctx.strokeStyle = '#c97f22';
      ctx.lineWidth = 6;
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI * 2 * i) / 6;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * (cap.radius + 10), Math.sin(a) * (cap.radius + 10));
        ctx.stroke();
      }

      // Drum outer ring
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.arc(0, 0, cap.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#e0a94f';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Inner brass hub
      ctx.fillStyle = '#e0a94f';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, 0, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Brake pawl indicator
      ctx.fillStyle = cap.brakeEngaged ? '#fb7185' : '#64748b';
      ctx.beginPath();
      ctx.arc(cap.radius + 4, -cap.radius + 8, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(cap.brakeEngaged ? 'BRAKE ON' : 'DRAG / CRANK', 0, -cap.radius - 16);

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
  // 12. Main Game Engine & UI Coordinator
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

      this.elLevel = document.getElementById('ui-level');
      this.elPressure = document.getElementById('ui-pressure');
      this.elScore = document.getElementById('ui-score');
      this.elBrakeBtn = document.getElementById('ctrl-brake');
      this.elSoundBtn = document.getElementById('btn-sound');

      this.elOverlay = document.getElementById('overlay-screen');
      this.elOverlayKicker = document.getElementById('overlay-kicker');
      this.elOverlayTitle = document.getElementById('overlay-title');
      this.elOverlayDesc = document.getElementById('overlay-desc');
      this.elOverlayMetrics = document.getElementById('overlay-metrics');
      this.btnOverlayPrimary = document.getElementById('btn-overlay-primary');
      this.btnOverlaySecondary = document.getElementById('btn-overlay-secondary');

      document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-restart').addEventListener('click', () => this.restartLevel());
      this.elSoundBtn.addEventListener('click', () => this.toggleMute());

      InputSystem.init(this.canvas);
      LevelSystem.loadLevel(0);
      this.showOverlay(
        'HARBOR LOCK ENGINEERING',
        'HALYCON CAPSTON',
        'Operate the dockside capstan to haul heavy barges safely into the Berth Zone. Balance chain tension, currents, and hydraulic pressure!',
        'LAUNCH SHIFT',
        () => this.startGame()
      );

      this.lastTime = performance.now();
      requestAnimationFrame((t) => this.loop(t));
    },

    startGame() {
      SoundSystem.ensureContext();
      GameState.score = 0;
      LevelSystem.loadLevel(0);
      GameState.status = 'playing';
      this.elOverlay.classList.add('hidden');
      this.syncHUD();
    },

    restartLevel() {
      LevelSystem.loadLevel(GameState.levelIndex);
      GameState.status = 'playing';
      this.elOverlay.classList.add('hidden');
      this.syncHUD();
    },

    nextLevel() {
      if (GameState.levelIndex + 1 < LevelSystem.levels.length) {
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
      this.elSoundBtn.textContent = GameState.sound.muted ? '🔇' : '🔊';
    },

    triggerLevelClear() {
      const hullBonus = GameState.barge.hullIntegrity * 3;
      const timeBonus = Math.max(0, Math.round(180 - GameState.levelTime * 3));
      GameState.score += 250 + hullBonus + timeBonus;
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
      this.elBrakeBtn.classList.toggle('engaged', GameState.capstan.brakeEngaged);
      this.elBrakeBtn.setAttribute('aria-pressed', String(GameState.capstan.brakeEngaged));
    },

    loop(now) {
      const dt = Math.min(0.033, (now - this.lastTime) / 1000);
      this.lastTime = now;
      GameState.elapsedTime += dt;

      if (GameState.status === 'playing') {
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
      } else {
        // Keep ambient harbor waves gently moving behind title/pause overlays
        WaterSystem.update(dt, GameState.elapsedTime);
        ChainSystem.update(dt);
      }

      Renderer.render(this.ctx);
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
    GameEngine,
  };

  window.addEventListener('DOMContentLoaded', () => {
    GameEngine.init();
  });
})();
