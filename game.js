/**
 * Halcyon Capstan — Nautical Harbor Engineering & Capstan Simulation Game
 * Architecture:
 *  1. Centralized GameState & Object Pool (ParticlePool)
 *  2. Procedural Web Audio Engine (SoundSystem)
 *  3. Progressive 5-Shift Campaign & Tutorial (LevelSystem, TutorialSystem, FxSystem)
 *  4. Tidepool Water, Shifting Currents & Moon-Tide Eddies (WaterSystem)
 *  5. Multi-Node Capstan Machinery & Verlet Anchor Chains (CapstanSystem, ChainSystem)
 *  6. Barge Buoyancy/Drag & Boiler Pressure Control (BargeSystem, PressureSystem)
 *  7. Custom 2D Collision Detection & SAT Separation (PhysicsSystem)
 *  8. Unified Keyboard, Pointer & Touch Input (InputSystem)
 *  9. Cached Offscreen Canvas Renderer & Fixed-Timestep Loop (Renderer, GameEngine)
 */
(() => {
  'use strict';

  // =========================================================================
  // 1. Constants & Centralized Game State
  // =========================================================================
  const LOGICAL_WIDTH = 960;
  const LOGICAL_HEIGHT = 600;

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // Lightweight Object Pool to reuse short-lived particle & FX objects (zero GC churn)
  const ParticlePool = {
    free: Object.create(null),
    stats: Object.create(null),

    acquire(key, activeArr, maxCap) {
      let freeList = this.free[key];
      if (!freeList) {
        freeList = [];
        this.free[key] = freeList;
      }
      let st = this.stats[key];
      if (!st) {
        st = { reused: 0, allocated: 0 };
        this.stats[key] = st;
      }
      if (activeArr.length >= maxCap) {
        st.reused += 1;
        return activeArr.shift();
      }
      if (freeList.length > 0) {
        st.reused += 1;
        return freeList.pop();
      }
      st.allocated += 1;
      return {};
    },

    releaseAt(key, activeArr, idx, maxFree = 64) {
      const dead = activeArr[idx];
      const last = activeArr.pop();
      if (idx < activeArr.length) activeArr[idx] = last;
      if (!dead) return;
      let freeList = this.free[key];
      if (!freeList) {
        freeList = [];
        this.free[key] = freeList;
      }
      if (freeList.length < maxFree) freeList.push(dead);
    },

    releaseAll(key, activeArr, maxFree = 64) {
      if (!activeArr || !activeArr.length) return;
      let freeList = this.free[key];
      if (!freeList) {
        freeList = [];
        this.free[key] = freeList;
      }
      while (activeArr.length > 0) {
        const obj = activeArr.pop();
        if (freeList.length < maxFree) freeList.push(obj);
      }
    },
  };

  const GameState = {
    logicalWidth: LOGICAL_WIDTH,
    logicalHeight: LOGICAL_HEIGHT,
    status: 'title', // 'title' | 'playing' | 'paused' | 'level_clear' | 'game_over' | 'victory'
    levelIndex: 0,
    selectedLevelIndex: 0,
    unlockedLevelIndex: 0,
    clearedLevels: {},
    levelRecords: {},
    score: 0,
    elapsedTime: 0,
    levelTime: 0,
    failReason: '',
    objectives: {
      tier: 'Introductory',
      haulProgress: 0,
      remainingPx: 0,
      haulingDistance: 415,
      berthProgress: 0,
      secondaryLabel: '',
      completed: false,
      failed: false,
    },

    input: {
      haul: false,
      slack: false,
      vent: false,
      trimUp: false,
      trimDown: false,
      brakeToggleQueued: false,
      pointerDown: false,
      pointerOnCapstan: false,
      pointerX: 0,
      pointerY: 0,
      prevPointerAngle: 0,
      hoverCapstanIndex: -1,
      feedbackText: '',
      feedbackUntil: 0,
    },

    water: {
      baseY: 388,
      nodeCount: 49,
      nodes: [],
      waveAmp: 8,
      waveFreq: 1.8,
      currentSpeed: 14, // positive pushes seaward (right)
      surgeAmp: 10,
      surgeFreq: 0.7,
      shiftAmp: 12,
      shiftFreq: 0.28,
      currentVector: { x: 14, y: 0, magnitude: 14, dir: 1 },
      flowParticles: [],
      eddies: [],
      eddiesActive: false,
      movingEddies: false,
      ripples: [],
      splashes: [],
    },

    advanced: {
      isAdvanced: false,
      consecutiveNodeTime: 0,
      lastNodeIndex: 0,
      nodeSwitchCount: 0,
      loadConcentration: 1,
      recommendedNodeIndex: -1,
      currentSurgeActive: false,
      eddyResistance: 0,
    },

    tutorial: {
      enabled: true,
      stepIndex: 0,
      completedSteps: [false, false, false, false, false],
      switchedNode: false,
      wrapStartCoils: 1,
      ratchetCount: 0,
      tensionHoldTime: 0,
      bannerPulse: 0,
    },

    collisions: {
      inDockingZone: false,
      inEddy: false,
      chainInEddy: false,
      eddyWarningActive: false,
      eddyStrength: 0,
      eddyIntensity: 0,
      rockContact: false,
      capstanContacts: 0,
      chainSnags: 0,
      lastContactType: '',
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
      teethCount: 12,
      pawlBounce: 0,
      pawlLifted: false,
      ratchetLocked: true,
      tensionLimitHit: false,
    },
    capstans: [],
    selectedCapstanIndex: 0,
    ratchetSparks: [],

    chain: {
      linkCount: 28,
      links: [],
      interChains: [],
      currentLength: 520,
      minLength: 42,
      maxLength: 740,
      tension: 0, // 0..1
      tensionLimit: 0.96,
      snapped: false,
      ratchetOffset: 0,
      wrappedCoils: 1,
      snagCount: 0,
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
      mass: 2.4,
      inertia: 1.9,
      linearDrag: 2.1,
      quadraticDrag: 0.02,
      momentumX: 0,
      momentumY: 0,
      maxSpeedX: 145,
      maxSpeedY: 130,
      maxPitch: 0.34,
      hullIntegrity: 100,
      dockedTime: 0,
      requiredDockTime: 1.6,
      berthMinX: 190,
      berthMaxX: 350,
    },

    pressure: {
      value: 0, // 0..100
      needleValue: 0, // smoothed gauge needle position
      safeMax: 60,
      warnMax: 85,
      redline: 100,
      max: 100,
      warningPulse: 0,
      overpressureTimer: 0,
      overpressureLimit: 0.45,
      ventCooldown: 0,
      steamParticles: [],
    },

    obstacles: [],
    fx: {
      foamParticles: [],
      smokeParticles: [],
      dockParticles: [],
    },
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
  // 2. Sound System (Complete Procedural Web Audio API + Ocean Ambience)
  // =========================================================================
  const SoundSystem = {
    ctx: null,
    masterGain: null,
    noiseBuffer: null,
    ambienceSource: null,
    ambienceFilter: null,
    ambienceGain: null,
    ambienceActive: false,
    lastEvent: '',
    eventCounts: {},
    cooldowns: {},
    pendingTimers: [],

    clearPending() {
      while (this.pendingTimers.length > 0) {
        clearTimeout(this.pendingTimers.pop());
      }
    },

    scheduleTone(delayMs, fn) {
      const id = setTimeout/**
 * Halcyon Capstan — Nautical Harbor Engineering & Capstan Simulation Game
 * Architecture:
 *  1. Centralized GameState & Object Pool (ParticlePool)
 *  2. Procedural Web Audio Engine (SoundSystem)
 *  3. Progressive 5-Shift Campaign & Tutorial (LevelSystem, TutorialSystem, FxSystem)
 *  4. Tidepool Water, Shifting Currents & Moon-Tide Eddies (WaterSystem)
 *  5. Multi-Node Capstan Machinery & Verlet Anchor Chains (CapstanSystem, ChainSystem)
 *  6. Barge Buoyancy/Drag & Boiler Pressure Control (BargeSystem, PressureSystem)
 *  7. Custom 2D Collision Detection & SAT Separation (PhysicsSystem)
 *  8. Unified Keyboard, Pointer & Touch Input (InputSystem)
 *  9. Cached Offscreen Canvas Renderer & Fixed-Timestep Loop (Renderer, GameEngine)
 */
(() => {
        const idx = this.pendingTimers.indexOf(id);
        if (idx !== -1) this.pendingTimers.splice(idx, 1);
        fn();
      }, delayMs);
      this.pendingTimers.push(id);
    },

    trackEvent(name) {
      this.lastEvent = name;
      this.eventCounts[name] = (this.eventCounts[name] || 0) + 1;
    },

    canPlay(key, cooldownSec = 0.25) {
      const t = GameState.elapsedTime || 0;
      if (this.cooldowns[key] && t < this.cooldowns[key]) return false;
      this.cooldowns[key] = t + cooldownSec;
      return true;
    },

    ensureContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain ? this.ctx.createGain() : null;
        if (this.masterGain) {
          this.syncMasterGain();
          this.masterGain.connect(this.ctx.destination);
        }
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch/**
 * Halcyon Capstan — Nautical Harbor Engineering & Capstan Simulation Game
 * Architecture:
 *  1. Centralized GameState & Object Pool (ParticlePool)
 *  2. Procedural Web Audio Engine (SoundSystem)
 *  3. Progressive 5-Shift Campaign & Tutorial (LevelSystem, TutorialSystem, FxSystem)
 *  4. Tidepool Water, Shifting Currents & Moon-Tide Eddies (WaterSystem)
 *  5. Multi-Node Capstan Machinery & Verlet Anchor Chains (CapstanSystem, ChainSystem)
 *  6. Barge Buoyancy/Drag & Boiler Pressure Control (BargeSystem, PressureSystem)
 *  7. Custom 2D Collision Detection & SAT Separation (PhysicsSystem)
 *  8. Unified Keyboard, Pointer & Touch Input (InputSystem)
 *  9. Cached Offscreen Canvas Renderer & Fixed-Timestep Loop (Renderer, GameEngine)
 */
(() => {});
      }
      if (!this.ambienceActive && !GameState.sound.muted) {
        this.startOceanAmbience();
      }
      return this.ctx;
    },

    syncMasterGain() {
      if (!this.masterGain || !this.ctx) return;
      const target = GameState.sound.muted ? 0 : clamp(GameState.sound.volume, 0, 1);
      if (this.masterGain.gain && typeof this.masterGain.gain.setValueAtTime === 'function') {
        this.masterGain.gain.setValueAtTime(target, this.ctx.currentTime || 0);
      } else if (this.masterGain.gain) {
        this.masterGain.gain.value = target;
      }
    },

    setVolume(vol) {
      GameState.sound.volume = clamp(vol, 0, 1);
      if (GameState.sound.volume > 0 && GameState.sound.muted) {
        GameState.sound.muted = false;
      }
      if (GameState.sound.volume > 0 && !GameState.sound.muted) {
        this.ensureContext();
      }
      this.syncMasterGain();
    },

    setMuted(flag) {
      GameState.sound.muted = Boolean(flag);
      this.syncMasterGain();
      if (!GameState.sound.muted) {
        this.ensureContext();
      }
    },

    ensureNoiseBuffer() {
      if (this.noiseBuffer || !this.ctx || typeof this.ctx.createBuffer !== 'function') return this.noiseBuffer;
      const sampleRate = this.ctx.sampleRate || 44100;
      const len = Math.floor(sampleRate * 1.5);
      const buf = this.ctx.createBuffer(1, len, sampleRate);
      const data = buf.getChannelData(0);
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.04 * white) / 1.04;
        data[i] = white * 0.45 + lastOut * 1.4;
      }
      this.noiseBuffer = buf;
      return buf;
    },

    playTone(freq, duration = 0.1, type = 'triangle', volume = 0.09, slideTo = null) {
      const ctx = this.ensureContext();
      if (!ctx || GameState.sound.muted || GameState.sound.volume <= 0.01) return;
      const now = ctx.currentTime || 0;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const scaledVol = Math.max(0.001, volume);
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(scaledVol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
      osc.connect(gain);
      gain.connect(this.masterGain || ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    },

    playNoise(duration = 0.2, filterFreq = 650, filterType = 'bandpass', volume = 0.05) {
      const ctx = this.ensureContext();
      if (!ctx || GameState.sound.muted || GameState.sound.volume <= 0.01) return;
      const buf = this.ensureNoiseBuffer();
      if (!buf || typeof ctx.createBufferSource !== 'function') return;
      const now = ctx.currentTime || 0;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(filterFreq, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(volume, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain || ctx.destination);
      src.start(now);
      src.stop(now + duration + 0.02);
    },

    startOceanAmbience() {
      if (this.ambienceActive || !this.ctx || typeof this.ctx.createBufferSource !== 'function') return;
      const buf = this.ensureNoiseBuffer();
      if (!buf) return;
      const now = this.ctx.currentTime || 0;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(340, now);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.032, now);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain || this.ctx.destination);
      src.start(now);
      this.ambienceSource = src;
      this.ambienceFilter = filter;
      this.ambienceGain = gain;
      this.ambienceActive = true;
      this.trackEvent('oceanAmbience');
    },

    updateAmbience(dt) {
      if (!this.ambienceActive || !this.ctx || !this.ambienceFilter || !this.ambienceGain) return;
      const t = GameState.elapsedTime || 0;
      const waveFactor = clamp((GameState.water.waveAmp || 7) / 18, 0.2, 1);
      const swell = 0.5 + 0.5 * Math.sin(t * 0.75);
      const cutoff = 240 + waveFactor * 260 + swell * 150;
      const surfVol = GameState.sound.muted ? 0 : 0.022 + waveFactor * 0.028 + swell * 0.015;
      const now = this.ctx.currentTime || 0;
      this.ambienceFilter.frequency.setTargetAtTime(cutoff, now, Math.max(0.05, dt));
      this.ambienceGain.gain.setTargetAtTime(surfVol, now, Math.max(0.05, dt));
    },

    capstanCreak(speed = 1) {
      this.trackEvent('capstanRotation');
      if (!this.canPlay('creak', 0.14)) return;
      const f = 82 + clamp(Math.abs(speed), 0.2, 4) * 18;
      this.playTone(f, 0.075, 'triangle', 0.026, f * 0.85);
    },

    ratchetClick(pitchScale = 1, tension = 0) {
      this.trackEvent('capstanRotation');
      // High crisp metallic pawl snap + low drum gear clack
      const p = clamp(pitchScale, 0.7, 1.8);
      this.playTone(230 * p, 0.032, 'square', 0.042 + tension * 0.02, 120 * p);
      this.playTone(96 * p, 0.045, 'triangle', 0.055, 62);
    },

    chainRattle(intensity = 1) {
      this.trackEvent('chainRattle');
      if (!this.canPlay('rattle', 0.16)) return;
      const s = clamp(intensity, 0.4, 1.5);
      this.playNoise(0.11, 2400 + s * 600, 'highpass', 0.032 * s);
      this.playTone(1180 + Math.random() * 240, 0.035, 'square', 0.018 * s, 720);
    },

    ratchetClank() {
      this.trackEvent('metalImpact');
      this.playTone(145, 0.09, 'sawtooth', 0.075, 78);
      this.playTone(540, 0.05, 'square', 0.035, 310);
    },

    metalImpact(severity = 1) {
      this.trackEvent('metalImpact');
      if (!this.canPlay('impact', 0.12)) return;
      const s = clamp(severity, 0.5, 1.8);
      this.playTone(165 * s, 0.14, 'sawtooth', 0.08 * s, 64);
      this.playTone(620, 0.09, 'square', 0.045 * s, 280);
      this.playNoise(0.12, 1600, 'bandpass', 0.04 * s);
    },

    mechanicalStrain(tension = 0.8) {
      this.trackEvent('mechanicalStrain');
      if (!this.canPlay('strain', 0.42)) return;
      const f = 110 + tension * 65;
      this.playTone(f, 0.24, 'sawtooth', 0.035 * tension, f * 1.18);
      this.playNoise(0.16, 950, 'bandpass', 0.022 * tension);
    },

    pawlLift() {
      this.trackEvent('pawlLift');
      this.playTone(310, 0.055, 'triangle', 0.05, 440);
    },

    brakeToggle(engaged) {
      this.trackEvent('brakeToggle');
      this.playTone(engaged ? 220 : 340, 0.09, 'triangle', 0.09, engaged ? 140 : 420);
    },

    ventSteam() {
      this.trackEvent('ventSteam');
      this.playTone(480, 0.16, 'sawtooth', 0.04, 180);
      this.playNoise(0.22, 1800, 'highpass', 0.05);
    },

    waterLap(intensity = 0.8) {
      this.trackEvent('waterMovement');
      if (!this.canPlay('waterLap', 0.28)) return;
      this.playNoise(0.18, 420 + intensity * 280, 'bandpass', 0.038 * intensity);
    },

    splash() {
      this.trackEvent('waterMovement');
      this.playTone(210, 0.14, 'sine', 0.07, 90);
      this.playNoise(0.16, 720, 'bandpass', 0.045);
    },

    collision() {
      this.trackEvent('metalImpact');
      this.playTone(115, 0.22, 'sawtooth', 0.11, 52);
      this.playNoise(0.14, 900, 'lowpass', 0.05);
    },

    alarmBeep() {
      this.trackEvent('pressureWarning');
      this.playTone(690, 0.09, 'square', 0.05);
    },

    eddyActivate(moving = false) {
      this.trackEvent('eddyActivation');
      if (!this.canPlay('eddyAct', 0.25)) return;
      this.playTone(moving ? 140 : 120, 0.32, 'sine', 0.075, moving ? 260 : 210);
      this.playNoise(0.32, 520, 'bandpass', 0.055);
    },

    dockLock(isComplete = false) {
      this.trackEvent('docking');
      if (isComplete) {
        this.playTone(523.25, 0.26, 'triangle', 0.09, 659.25);
        this.playTone(261.63, 0.22, 'sine', 0.07);
      } else {
        this.playTone(440, 0.16, 'triangle', 0.065, 523.25);
      }
    },

    levelClear() {
      this.clearPending();
      this.trackEvent('victory');
      this.dockLock(true);
      [392, 493.88, 587.33, 783.99].forEach((f, idx) => {
        this.scheduleTone(idx * 90, () => this.playTone(f, 0.22, 'triangle', 0.11));
      });
    },

    gameOver() {
      this.clearPending();
      this.trackEvent('failure');
      this.metalImpact(1.3);
      [260, 210, 155].forEach((f, idx) => {
        this.scheduleTone(idx * 110, () => this.playTone(f, 0.24, 'sawtooth', 0.09));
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
        tier: 'Introductory',
        name: 'Sheltered Cove Tidepool',
        subtitle: 'Introductory Shift: master node selection, chain wrapping, ratcheting & tension against shifting currents. Moon-tide eddies remain inactive.',
        objectiveLabel: 'Moor light barge in Sheltered Berth (Calm Cove)',
        startX: 700,
        berthMinX: 205,
        berthMaxX: 365,
        haulingDistance: 415,
        requiredDockTime: 1.4,
        bargeWeight: 2.1,
        capstanCount: 2,
        chainConfig: { linkCount: 28, tensionLimit: 0.98, minLength: 42, maxLength: 740 },
        currentStrength: { baseSpeed: 14, surgeAmp: 5, waveAmp: 7, shiftAmp: 8, shiftFreq: 0.24 },
        pressureTolerance: { safeMax: 65, warnMax: 88, redline: 100, buildRate: 18, overpressureLimit: 0.5 },
        eddyActivity: { active: false, moving: false, count: 0, intensityScale: 0 },
        currentSpeed: 14,
        surgeAmp: 5,
        waveAmp: 7,
        pressureBuildRate: 18,
        eddiesActive: false,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
        ],
        obstacles: [],
      },
      {
        id: 2,
        tier: 'Intermediate',
        name: 'Outbound Ebb Tide',
        subtitle: 'Stronger ebb current pulls the barge seaward. Navigate past channel buoy and steady the 3-winch relay.',
        objectiveLabel: 'Haul past outer channel buoy & hold berth against ebb',
        startX: 730,
        berthMinX: 200,
        berthMaxX: 350,
        haulingDistance: 455,
        requiredDockTime: 1.55,
        bargeWeight: 2.35,
        capstanCount: 3,
        chainConfig: { linkCount: 28, tensionLimit: 0.96, minLength: 42, maxLength: 760 },
        currentStrength: { baseSpeed: 22, surgeAmp: 8, waveAmp: 10, shiftAmp: 10, shiftFreq: 0.28 },
        pressureTolerance: { safeMax: 60, warnMax: 85, redline: 100, buildRate: 23, overpressureLimit: 0.45 },
        eddyActivity: { active: true, moving: false, count: 2, intensityScale: 0.9 },
        currentSpeed: 22,
        surgeAmp: 8,
        waveAmp: 10,
        pressureBuildRate: 23,
        eddiesActive: true,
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
        tier: 'Intermediate',
        name: 'Reef Narrows',
        subtitle: 'Time your hauling as swells lift the heavy freighter over submerged reef markers.',
        objectiveLabel: 'Clear submerged reef & buoy without hull breach',
        startX: 745,
        berthMinX: 200,
        berthMaxX: 345,
        haulingDistance: 472,
        requiredDockTime: 1.65,
        bargeWeight: 2.55,
        capstanCount: 3,
        chainConfig: { linkCount: 28, tensionLimit: 0.95, minLength: 42, maxLength: 780 },
        currentStrength: { baseSpeed: 26, surgeAmp: 10, waveAmp: 13, shiftAmp: 12, shiftFreq: 0.32 },
        pressureTolerance: { safeMax: 56, warnMax: 82, redline: 98, buildRate: 26, overpressureLimit: 0.42 },
        eddyActivity: { active: true, moving: false, count: 2, intensityScale: 1.0 },
        currentSpeed: 26,
        surgeAmp: 10,
        waveAmp: 13,
        pressureBuildRate: 26,
        eddiesActive: true,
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
        tier: 'Advanced',
        name: 'Lock Gate Surge',
        subtitle: 'Hydraulic lock gates cycle open and shut. Distribute load across 4 winches & brake on surges!',
        objectiveLabel: 'Rotate 4 capstan nodes & thread cycling hydraulic lock gate',
        startX: 755,
        berthMinX: 195,
        berthMaxX: 340,
        haulingDistance: 487,
        requiredDockTime: 1.8,
        bargeWeight: 2.85,
        capstanCount: 4,
        chainConfig: { linkCount: 30, tensionLimit: 0.94, minLength: 42, maxLength: 800 },
        currentStrength: { baseSpeed: 30, surgeAmp: 12, waveAmp: 14, shiftAmp: 15, shiftFreq: 0.38 },
        pressureTolerance: { safeMax: 52, warnMax: 78, redline: 96, buildRate: 29, overpressureLimit: 0.38 },
        eddyActivity: { active: true, moving: true, count: 3, intensityScale: 1.1 },
        currentSpeed: 30,
        surgeAmp: 12,
        waveAmp: 14,
        pressureBuildRate: 29,
        eddiesActive: true,
        movingEddies: true,
        isAdvanced: true,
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
        tier: 'Advanced',
        name: 'Tempest Mooring',
        subtitle: 'Advanced Shift: balance load across 4 interconnected nodes, counter receding moon-tide eddies & steer a treacherous route.',
        objectiveLabel: 'Master 4-winch load rotation through 3 receding eddies & storm route',
        startX: 775,
        berthMinX: 195,
        berthMaxX: 325,
        haulingDistance: 515,
        requiredDockTime: 1.9,
        bargeWeight: 3.15,
        capstanCount: 4,
        chainConfig: { linkCount: 32, tensionLimit: 0.92, minLength: 42, maxLength: 820 },
        currentStrength: { baseSpeed: 32, surgeAmp: 15, waveAmp: 16, shiftAmp: 18, shiftFreq: 0.42 },
        pressureTolerance: { safeMax: 48, warnMax: 75, redline: 95, buildRate: 34, overpressureLimit: 0.35 },
        eddyActivity: { active: true, moving: true, count: 3, intensityScale: 1.2 },
        currentSpeed: 32,
        surgeAmp: 15,
        waveAmp: 16,
        pressureBuildRate: 34,
        eddiesActive: true,
        movingEddies: true,
        isAdvanced: true,
        capstanNodes: [
          { id: 'A', name: 'Pier Winch', x: 144, y: 318, radius: 27, power: 1.0, linkedTo: null },
          { id: 'B', name: 'Terrace Winch', x: 64, y: 290, radius: 25, power: 0.95, linkedTo: 0 },
          { id: 'C', name: 'Bluff Anchor', x: 44, y: 218, radius: 23, power: 0.9, linkedTo: 1 },
          { id: 'D', name: 'Quay Winch', x: 84, y: 368, radius: 23, power: 1.05, linkedTo: 0 },
        ],
        obstacles: [
          { type: 'buoy', x: 645, y: 378, baseY: 378, radius: 19, phase: 0.4 },
          { type: 'reef', x: 545, y: 424, baseY: 424, radius: 23, phase: 0 },
          { type: 'gate', x: 435, y: 315, width: 22, height: 112, phase: 1.1, period: 4.8 },
          { type: 'reef', x: 355, y: 427, baseY: 427, radius: 21, phase: 0 },
        ],
      },
    ],

    getCurrentLevel() {
      return this.levels[GameState.levelIndex] || this.levels[0];
    },

    isUnlocked(index) {
      return index >= 0 && index < this.levels.length && index <= GameState.unlockedLevelIndex;
    },

    unlockNext() {
      const next = clamp(GameState.levelIndex + 1, 0, this.levels.length - 1);
      if (next > GameState.unlockedLevelIndex) {
        GameState.unlockedLevelIndex = next;
      }
      return GameState.unlockedLevelIndex;
    },

    recordCompletion(timeSec, hull) {
      const lvl = this.getCurrentLevel();
      GameState.clearedLevels[lvl.id] = true;
      const prev = GameState.levelRecords[lvl.id] || { cleared: true, bestTime: Infinity, bestHull: 0, clears: 0 };
      GameState.levelRecords[lvl.id] = {
        cleared: true,
        bestTime: Math.min(prev.bestTime, timeSec),
        bestHull: Math.max(prev.bestHull, hull),
        clears: prev.clears + 1,
      };
      this.unlockNext();
    },

    updateObjectives() {
      const lvl = this.getCurrentLevel();
      const b = GameState.barge;
      const berthMid = (lvl.berthMinX + lvl.berthMaxX) * 0.5;
      const totalDist = lvl.haulingDistance || Math.max(100, lvl.startX - berthMid);
      const remainingPx = Math.max(0, b.x - lvl.berthMaxX);
      const haulProgress = clamp((lvl.startX - b.x) / totalDist, 0, 1);
      const berthProgress = clamp(b.dockedTime / Math.max(0.1, b.requiredDockTime), 0, 1);

      GameState.objectives = {
        tier: lvl.tier,
        haulProgress,
        remainingPx,
        haulingDistance: totalDist,
        berthProgress,
        secondaryLabel: lvl.objectiveLabel || lvl.subtitle,
        completed: this.checkCompletion(),
        failed: Boolean(this.checkFailure()),
      };
    },

    checkCompletion() {
      const b = GameState.barge;
      const ch = GameState.chain;
      return (
        GameState.collisions.inDockingZone &&
        b.dockedTime >= b.requiredDockTime &&
        !ch.snapped &&
        b.hullIntegrity > 0
      );
    },

    checkFailure() {
      const lvl = this.getCurrentLevel();
      const b = GameState.barge;
      const ch = GameState.chain;
      const redline = (lvl.pressureTolerance && lvl.pressureTolerance.redline) || GameState.pressure.redline;

      if (b.hullIntegrity <= 0) {
        return 'The barge hull sustained critical collision damage!';
      }
      if (ch.snapped) {
        return GameState.failReason || 'The anchor chain ruptured under excessive load!';
      }
      if (GameState.pressure.value > redline) {
        return `Capstan boiler exceeded ${redline}% pressure tolerance!`;
      }
      return null;
    },

    resetCampaign() {
      GameState.score = 0;
      GameState.selectedLevelIndex = 0;
      GameState.unlockedLevelIndex = 0;
      GameState.clearedLevels = {};
      GameState.levelRecords = {};
    },

    loadLevel(index) {
      GameState.levelIndex = clamp(index, 0, this.levels.length - 1);
      const lvl = this.getCurrentLevel();

      GameState.levelTime = 0;
      GameState.failReason = '';
      GameState.camera.shakeTime = 0;
      GameState.camera.shakeMag = 0;
      ParticlePool.releaseAll('ripple', GameState.water.ripples);
      ParticlePool.releaseAll('splash', GameState.water.splashes);
      ParticlePool.releaseAll('steam', GameState.pressure.steamParticles);
      ParticlePool.releaseAll('spark', GameState.ratchetSparks);
      ParticlePool.releaseAll('foam', GameState.fx.foamParticles);
      ParticlePool.releaseAll('smoke', GameState.fx.smokeParticles);
      ParticlePool.releaseAll('dock', GameState.fx.dockParticles);
      GameState.collisions = {
        inDockingZone: false,
        inEddy: false,
        chainInEddy: false,
        eddyWarningActive: false,
        eddyStrength: 0,
        eddyIntensity: 0,
        rockContact: false,
        capstanContacts: 0,
        chainSnags: 0,
        lastContactType: '',
      };

      // Reset Water from per-level currentStrength & eddyActivity specs
      const cs = lvl.currentStrength || {};
      const ea = lvl.eddyActivity || {};
      GameState.water.currentSpeed = cs.baseSpeed ?? lvl.currentSpeed;
      GameState.water.surgeAmp = cs.surgeAmp ?? lvl.surgeAmp;
      GameState.water.waveAmp = cs.waveAmp ?? lvl.waveAmp;
      GameState.water.shiftAmp = cs.shiftAmp ?? (lvl.isAdvanced ? Math.max(12, lvl.surgeAmp * 1.25) : Math.max(8, lvl.surgeAmp * 1.15));
      GameState.water.shiftFreq = cs.shiftFreq ?? (lvl.isAdvanced ? 0.42 : 0.28);
      GameState.water.ripples = [];
      GameState.water.splashes = [];
      const eddiesOn = ea.active !== undefined ? ea.active : lvl.eddiesActive !== false;
      const eddiesMoving = ea.moving !== undefined ? ea.moving : Boolean(lvl.movingEddies);
      WaterSystem.init(eddiesOn, eddiesMoving);

      // Reset Advanced Stage load distribution metrics
      GameState.advanced = {
        isAdvanced: Boolean(lvl.isAdvanced),
        consecutiveNodeTime: 0,
        lastNodeIndex: 0,
        nodeSwitchCount: 0,
        loadConcentration: 1,
        recommendedNodeIndex: -1,
        currentSurgeActive: false,
        eddyResistance: 0,
      };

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
        teethCount: 12,
        pawlBounce: 0,
        pawlLifted: false,
        ratchetLocked: true,
        tensionLimitHit: false,
      }));
      GameState.selectedCapstanIndex = 0;
      GameState.capstan = GameState.capstans[0];
      GameState.ratchetSparks = [];

      // Reset Barge from per-level bargeWeight & berth geometry
      GameState.barge.x = lvl.startX;
      GameState.barge.y = GameState.water.baseY - 12;
      GameState.barge.vx = 0;
      GameState.barge.vy = 0;
      GameState.barge.angle = 0;
      GameState.barge.angularVel = 0;
      GameState.barge.mass = lvl.bargeWeight || 2.2 + GameState.levelIndex * 0.14;
      GameState.barge.momentumX = 0;
      GameState.barge.momentumY = 0;
      GameState.barge.hullIntegrity = 100;
      GameState.barge.dockedTime = 0;
      GameState.barge._wasInBerth = false;
      GameState.barge.requiredDockTime = lvl.requiredDockTime || 1.6;
      GameState.barge.berthMinX = lvl.berthMinX;
      GameState.barge.berthMaxX = lvl.berthMaxX;

      // Reset Chain from per-level chainConfig
      const cc = lvl.chainConfig || {};
      GameState.chain.linkCount = cc.linkCount || 28;
      GameState.chain.tensionLimit = cc.tensionLimit || 0.96;
      GameState.chain.minLength = cc.minLength || 42;
      GameState.chain.maxLength = cc.maxLength || 740;
      const primaryCap = GameState.capstans[0];
      const initialDist = Math.hypot(
        (GameState.barge.x - GameState.barge.width * 0.45) - (primaryCap.x + primaryCap.radius + 4),
        (GameState.barge.y - 6) - (primaryCap.y + 6)
      );
      GameState.chain.currentLength = clamp(initialDist + 16, GameState.chain.minLength, GameState.chain.maxLength);
      GameState.chain.wrappedCoils = clamp(
        1.2 + (GameState.chain.maxLength - GameState.chain.currentLength) / 115,
        1,
        6
      );
      GameState.chain.tension = 0;
      GameState.chain.snapped = false;
      GameState.chain.ratchetOffset = 0;
      GameState.chain.snagCount = 0;
      ChainSystem.init();

      // Reset Pressure from per-level pressureTolerance
      const pt = lvl.pressureTolerance || {};
      GameState.pressure.safeMax = pt.safeMax || 60;
      GameState.pressure.warnMax = pt.warnMax || 85;
      GameState.pressure.redline = pt.redline || 100;
      GameState.pressure.overpressureLimit = pt.overpressureLimit || 0.45;
      GameState.pressure.value = 0;
      GameState.pressure.needleValue = 0;
      GameState.pressure.warningPulse = 0;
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

      // Reset FX particle pools
      GameState.fx = {
        foamParticles: [],
        smokeParticles: [],
        dockParticles: [],
      };

      TutorialSystem.init(index === 0);
      this.updateObjectives();
    },
  };

  // =========================================================================
  // 3c. Performance-Bounded Pooled Particle Effects System (Foam, Smoke, Docking)
  // =========================================================================
  const FxSystem = {
    spawnFoam(x, y, vx = 0, count = 2) {
      const pool = GameState.fx.foamParticles;
      for (let i = 0; i < count; i++) {
        const p = ParticlePool.acquire('foam', pool, 36);
        p.x = x + (Math.random() - 0.5) * 14;
        p.y = y + (Math.random() - 0.5) * 4;
        p.vx = vx + (Math.random() - 0.5) * 28;
        p.vy = -(10 + Math.random() * 24);
        p.r = 1.6 + Math.random() * 2.4;
        p.life = 0;
        p.maxLife = 0.45 + Math.random() * 0.35;
        pool.push(p);
      }
    },

    spawnSmoke(x, y, count = 1) {
      const pool = GameState.fx.smokeParticles;
      for (let i = 0; i < count; i++) {
        const p = ParticlePool.acquire('smoke', pool, 24);
        p.x = x + (Math.random() - 0.5) * 4;
        p.y = y;
        p.vx = 14 + Math.random() * 18;
        p.vy = -(22 + Math.random() * 20);
        p.r = 3.5 + Math.random() * 3.5;
        p.life = 0;
        p.maxLife = 0.9 + Math.random() * 0.5;
        pool.push(p);
      }
    },

    spawnDockSparks(x, y, count = 4) {
      const pool = GameState.fx.dockParticles;
      for (let i = 0; i < count; i++) {
        const p = ParticlePool.acquire('dock', pool, 32);
        const a = Math.random() * Math.PI * 2;
        const spd = 25 + Math.random() * 75;
        p.x = x;
        p.y = y;
        p.vx = Math.cos(a) * spd;
        p.vy = Math.sin(a) * spd - 24;
        p.r = 2.0 + Math.random() * 2.2;
        p.life = 0;
        p.maxLife = 0.55 + Math.random() * 0.4;
        p.color = i % 2 === 0 ? '#34d399' : '#fde047';
        pool.push(p);
      }
    },

    update(dt) {
      const fx = GameState.fx;
      for (let i = fx.foamParticles.length - 1; i >= 0; i--) {
        const p = fx.foamParticles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          ParticlePool.releaseAt('foam', fx.foamParticles, i);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 48 * dt;
      }

      for (let i = fx.smokeParticles.length - 1; i >= 0; i--) {
        const p = fx.smokeParticles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          ParticlePool.releaseAt('smoke', fx.smokeParticles, i);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.r += 4.5 * dt;
      }

      for (let i = fx.dockParticles.length - 1; i >= 0; i--) {
        const p = fx.dockParticles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          ParticlePool.releaseAt('dock', fx.dockParticles, i);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 90 * dt;
      }
    },
  };

  // =========================================================================
  // 3b. Introductory Stage Step-by-Step Tutorial System
  // =========================================================================
  const TutorialSystem = {
    steps: [
      {
        id: 'select',
        title: '1. SELECT CAPSTAN NODE',
        instruction: 'Click Node B (Terrace Winch) or press Tab / NODE to switch capstans.',
        targetLabel: 'Target: Node B',
      },
      {
        id: 'wrap',
        title: '2. WRAP ANCHOR CHAIN',
        instruction: 'Hold Haul (D / →) or drag the drum wheel to wrap coils onto the capstan.',
        targetLabel: 'Wind Drum Coils',
      },
      {
        id: 'ratchet',
        title: '3. RATCHET MACHINERY',
        instruction: 'Press Space (or hold Haul) so the toothed ratchet pawl clicks & winds.',
        targetLabel: 'Ratchet 2 Teeth',
      },
      {
        id: 'tension',
        title: '4. MAINTAIN CHAIN TENSION',
        instruction: 'Keep tension in the safe band (22%–80%). Use Slack (A) or Vent (V) if hot.',
        targetLabel: 'Hold Sweet Band',
      },
      {
        id: 'haul',
        title: '5. HAUL BARGE TO BERTH',
        instruction: 'Pull the heavy barge against shifting currents into the green Docking Berth.',
        targetLabel: 'Moor in Berth',
      },
    ],

    init(isIntroStage) {
      const tut = GameState.tutorial;
      tut.enabled = Boolean(isIntroStage);
      tut.stepIndex = 0;
      tut.completedSteps = [false, false, false, false, false];
      tut.switchedNode = false;
      tut.wrapStartCoils = GameState.chain.wrappedCoils || 1.2;
      tut.ratchetCount = 0;
      tut.tensionHoldTime = 0;
      tut.bannerPulse = 0;
    },

    getCurrentStep() {
      return this.steps[GameState.tutorial.stepIndex] || this.steps[this.steps.length - 1];
    },

    recordNodeSwitch(idx) {
      const tut = GameState.tutorial;
      if (!tut.enabled) return;
      if (idx !== 0 || tut.stepIndex === 0) {
        tut.switchedNode = true;
      }
    },

    recordRatchet() {
      const tut = GameState.tutorial;
      if (!tut.enabled) return;
      tut.ratchetCount += 1;
    },

    advanceStep(idx) {
      const tut = GameState.tutorial;
      if (tut.completedSteps[idx]) return;
      tut.completedSteps[idx] = true;
      if (tut.stepIndex === idx && idx < this.steps.length - 1) {
        tut.stepIndex = idx + 1;
        tut.bannerPulse = 1;
        SoundSystem.pawlLift();
      }
    },

    update(dt) {
      const tut = GameState.tutorial;
      if (!tut.enabled || GameState.levelIndex !== 0) return;

      if (tut.bannerPulse > 0) {
        tut.bannerPulse = Math.max(0, tut.bannerPulse - dt * 1.8);
      }

      // Step 0: Select a node
      if (tut.switchedNode) {
        this.advanceStep(0);
      }

      // Step 1: Wrap anchor chains onto the capstan drum
      if (tut.completedSteps[0] && GameState.chain.wrappedCoils >= tut.wrapStartCoils + 0.12) {
        this.advanceStep(1);
      }

      // Step 2: Ratchet machinery
      if (tut.completedSteps[1] && tut.ratchetCount >= 2) {
        this.advanceStep(2);
      }

      // Step 3: Maintain chain tension inside target hauling band (22%..80%)
      if (tut.completedSteps[2]) {
        const tens = GameState.chain.tension;
        if (tens >= 0.22 && tens <= 0.80) {
          tut.tensionHoldTime += dt;
          if (tut.tensionHoldTime >= 0.35) {
            this.advanceStep(3);
          }
        }
      }

      // Step 4: Simple completion objective - moor barge in docking berth
      if (GameState.collisions.inDockingZone && GameState.barge.dockedTime >= GameState.barge.requiredDockTime) {
        tut.completedSteps[4] = true;
        tut.stepIndex = 4;
      }
    },
  };

  // =========================================================================
  // 4. Water Simulation System (Dynamic Currents, Wave Momentum & Ripples)
  // =========================================================================
  const WaterSystem = {
    init(eddiesActive = true, movingEddies = false) {
      const w = GameState.water;
      const count = w.nodeCount;
      w.nodes = [];
      for (let i = 0; i < count; i++) {
        w.nodes.push({
          y: w.baseY,
          vy: 0,
        });
      }

      // Seed suspended cove current flow streamlines
      w.flowParticles = [];
      for (let i = 0; i < 34; i++) {
        w.flowParticles.push({
          x: 185 + Math.random() * 660,
          y: w.baseY + 18 + Math.random() * 118,
          len: 14 + Math.random() * 18,
          phase: Math.random() * Math.PI * 2,
          alpha: 0.25 + Math.random() * 0.35,
        });
      }
      w.ripples = [];
      w.eddiesActive = Boolean(eddiesActive);
      w.movingEddies = Boolean(movingEddies);
      w.eddies = [
        {
          id: 'eddy-inner',
          x: 286,
          baseX: 286,
          y: w.baseY + 14,
          baseY: w.baseY + 14,
          radius: 40,
          dangerRadius: 46,
          intensity: 0.85,
          strength: 17,
          direction: 1,
          dir: 1,
          activationTime: 0,
          warningDuration: 1.6,
          movementPattern: w.movingEddies ? 'receding_sweep' : 'static',
          driftSpeed: 28,
          sweepRange: 0,
          active: w.eddiesActive,
          moving: w.movingEddies,
          state: w.eddiesActive ? 'active' : 'dormant',
          timeRemaining: 0,
          phase: 0.2,
        },
        {
          id: 'eddy-mid',
          x: 548,
          baseX: 548,
          y: w.baseY + 16,
          baseY: w.baseY + 16,
          radius: 44,
          dangerRadius: 52,
          intensity: 1.0,
          strength: 21,
          direction: -1,
          dir: -1,
          activationTime: 0,
          warningDuration: 1.8,
          movementPattern: w.movingEddies ? 'pendulum_surge' : 'static',
          driftSpeed: 34,
          sweepRange: 92,
          active: w.eddiesActive,
          moving: w.movingEddies,
          state: w.eddiesActive ? 'active' : 'dormant',
          timeRemaining: 0,
          phase: 2.1,
        },
      ];
      if (w.movingEddies) {
        w.eddies.push({
          id: 'eddy-outer',
          x: 710,
          baseX: 710,
          y: w.baseY + 14,
          baseY: w.baseY + 14,
          radius: 46,
          dangerRadius: 56,
          intensity: 1.2,
          strength: 25,
          direction: 1,
          dir: 1,
          activationTime: 2.0,
          warningDuration: 2.0,
          movementPattern: 'spiral_drift',
          driftSpeed: 38,
          sweepRange: 30,
          active: w.eddiesActive,
          moving: true,
          state: w.eddiesActive ? 'warning' : 'dormant',
          timeRemaining: 2.0,
          phase: 4.0,
        });
      }
      w.currentVector = { x: w.currentSpeed, y: 0, magnitude: Math.abs(w.currentSpeed), dir: w.currentSpeed >= 0 ? 1 : -1 };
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

    getSurfaceSlope(x) {
      const yL = this.getSurfaceY(x - 14);
      const yR = this.getSurfaceY(x + 14);
      return (yR - yL) / 28;
    },

    getCurrentVector(x, time) {
      const w = GameState.water;
      // Shifting multi-harmonic tidal current + spatial channel eddy + wave orbital momentum
      const tidalShift = Math.sin(time * w.shiftFreq) * w.shiftAmp;
      const surgePulse = Math.cos(time * w.surgeFreq + x * 0.007) * w.surgeAmp;
      const eddyWave = Math.sin(time * 1.35 - x * 0.014) * (w.waveAmp * 0.55);
      let vx = w.currentSpeed + tidalShift + surgePulse + eddyWave;
      const slope = this.getSurfaceSlope(x);
      let vy = slope * 26 + Math.cos(time * w.waveFreq + x * 0.015) * (w.waveAmp * 0.4);

      // Dynamic spiral current forces injected by active moon-tide eddies
      if (w.eddiesActive && w.eddies && w.eddies.length) {
        for (const ed of w.eddies) {
          if (!ed.active || ed.state !== 'active') continue;
          const reach = (ed.dangerRadius || ed.radius) * 1.35;
          const dx = x - ed.x;
          if (Math.abs(dx) < reach) {
            const factor = 1 - Math.abs(dx) / reach;
            const rotDir = ed.direction ?? ed.dir ?? 1;
            const inten = ed.intensity ?? 1;
            vx += (rotDir * Math.sin(time * 2.8 + dx * 0.07) * 0.45 + 0.6) * ed.strength * inten * factor;
            vy += rotDir * Math.cos(time * 3.1 + dx * 0.08) * ed.strength * 0.36 * factor;
          }
        }
      }

      return {
        x: vx,
        y: vy,
        magnitude: Math.hypot(vx, vy),
        dir: vx >= 0 ? 1 : -1,
      };
    },

    getEffectiveCurrent(time) {
      return this.getCurrentVector(GameState.barge.x || 500, time).x;
    },

    spawnRipple(x, y, maxRadius = 26) {
      const rp = ParticlePool.acquire('ripple', GameState.water.ripples, 28);
      rp.x = x;
      rp.y = y;
      rp.rx = 5;
      rp.ry = 2.2;
      rp.maxRx = maxRadius;
      rp.life = 0;
      rp.maxLife = 0.75 + Math.random() * 0.35;
      GameState.water.ripples.push(rp);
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
      if (Math.abs(velocityImpulse) > 25) {
        this.spawnRipple(x, this.getSurfaceY(x) + 4, 24 + Math.min(20, Math.abs(velocityImpulse) * 0.2));
      }
      if (Math.abs(velocityImpulse) > 40) {
        this.spawnSplash(x, this.getSurfaceY(x), 8);
      }
    },

    spawnSplash(x, y, count = 6) {
      const pool = GameState.water.splashes;
      for (let i = 0; i < count; i++) {
        const s = ParticlePool.acquire('splash', pool, 48);
        s.x = x + (Math.random() - 0.5) * 20;
        s.y = y;
        s.vx = (Math.random() - 0.5) * 90;
        s.vy = -(40 + Math.random() * 95);
        s.r = 1.8 + Math.random() * 2.5;
        s.life = 0;
        s.maxLife = 0.45 + Math.random() * 0.35;
        pool.push(s);
      }
    },

    update(dt, time) {
      const w = GameState.water;
      const nodes = w.nodes;
      const n = nodes.length;
      const spacing = LOGICAL_WIDTH / (n - 1);
      const stiffness = 85;
      const damping = 3.2;

      // Update live current vector sampled at mid-channel
      w.currentVector = this.getCurrentVector(GameState.barge.x || 480, time);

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

      // Advect subtle current indicator streamlines across the cove
      for (const fp of w.flowParticles) {
        const vec = this.getCurrentVector(fp.x, time);
        fp.x += vec.x * 1.45 * dt;
        fp.y += Math.sin(time * 2.1 + fp.phase) * 4 * dt;
        if (fp.x > 855) fp.x = 182;
        if (fp.x < 180) fp.x = 852;
      }

      // Advance receding moon-tide eddies with activation states & distinct movement patterns
      let anyWarning = false;
      if (w.eddiesActive && w.eddies && w.eddies.length) {
        const tClock = GameState.levelTime > 0 ? GameState.levelTime : time;
        for (const ed of w.eddies) {
          if (!ed.active) {
            ed.state = 'dormant';
            continue;
          }
          const prevState = ed.state;
          const actT = ed.activationTime || 0;
          const warnWin = ed.warningDuration || 1.8;
          if (tClock < actT) {
            ed.timeRemaining = Math.max(0, actT - tClock);
            if (tClock >= actT - warnWin) {
              ed.state = 'warning';
              anyWarning = true;
            } else {
              ed.state = 'dormant';
            }
          } else {
            ed.state = 'active';
            ed.timeRemaining = 0;
            if (prevState !== 'active') {
              SoundSystem.eddyActivate(Boolean(ed.moving));
            }
          }

          if (ed.state === 'active' && ed.moving) {
            const pattern = ed.movementPattern || 'receding_sweep';
            if (pattern === 'receding_sweep') {
              ed.x += (ed.driftSpeed || 28) * dt;
              if (ed.x > 825) ed.x = 225;
              ed.y = this.getSurfaceY(ed.x) + 14;
            } else if (pattern === 'pendulum_surge') {
              const range = ed.sweepRange || 92;
              ed.x = clamp(ed.baseX + Math.sin(tClock * 1.15 + ed.phase) * range, 225, 825);
              ed.y = this.getSurfaceY(ed.x) + 14 + Math.cos(tClock * 2.2 + ed.phase) * 4;
            } else if (pattern === 'spiral_drift') {
              ed.baseX += (ed.driftSpeed || 36) * 0.72 * dt;
              if (ed.baseX > 820) ed.baseX = 240;
              const orbitR = ed.sweepRange || 28;
              ed.x = clamp(ed.baseX + Math.cos(tClock * 2.4 + ed.phase) * orbitR, 225, 830);
              ed.y = this.getSurfaceY(ed.x) + 12 + Math.sin(tClock * 2.4 + ed.phase) * 7;
            }
          } else {
            ed.y = this.getSurfaceY(ed.x) + 14;
          }
        }
      }
      if (GameState.collisions) {
        GameState.collisions.eddyWarningActive = anyWarning;
      }
      if (GameState.advanced && GameState.advanced.isAdvanced) {
        GameState.advanced.currentSurgeActive = w.currentVector.x > 30;
      }

      // Expand water ripples
      for (let i = w.ripples.length - 1; i >= 0; i--) {
        const rp = w.ripples[i];
        rp.life += dt;
        if (rp.life >= rp.maxLife) {
          ParticlePool.releaseAt('ripple', w.ripples, i);
          continue;
        }
        const t = rp.life / rp.maxLife;
        rp.rx = lerp(5, rp.maxRx, t);
        rp.ry = lerp(2, rp.maxRx * 0.36, t);
      }

      // Update splash droplets
      for (let i = w.splashes.length - 1; i >= 0; i--) {
        const s = w.splashes[i];
        s.life += dt;
        if (s.life >= s.maxLife) {
          ParticlePool.releaseAt('splash', w.splashes, i);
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
      GameState.input.pointerOnCapstan = false;
      SoundSystem.ratchetClick(1.25);
      TutorialSystem.recordNodeSwitch(idx);
      if (GameState.advanced && GameState.advanced.isAdvanced && idx !== GameState.advanced.lastNodeIndex) {
        GameState.advanced.lastNodeIndex = idx;
        GameState.advanced.consecutiveNodeTime = 0;
        GameState.advanced.nodeSwitchCount += 1;
        if (GameState.advanced.recommendedNodeIndex === idx) {
          GameState.advanced.recommendedNodeIndex = -1;
        }
      }
      this.refreshVisualStates();
    },

    cycleNode(dir = 1) {
      if (!GameState.capstans.length) return;
      const len = GameState.capstans.length;
      this.selectNode((GameState.selectedCapstanIndex + dir + len) % len);
    },

    spawnRatchetSparks(cap, count = 4) {
      const sx = cap.x + cap.radius * 0.78;
      const sy = cap.y - cap.radius * 0.72;
      const pool = GameState.ratchetSparks;
      for (let i = 0; i < count; i++) {
        const sp = ParticlePool.acquire('spark', pool, 32);
        sp.x = sx;
        sp.y = sy;
        sp.vx = 25 + Math.random() * 85;
        sp.vy = -(30 + Math.random() * 85);
        sp.life = 0;
        sp.maxLife = 0.22 + Math.random() * 0.18;
        sp.color = Math.random() < 0.5 ? '#fde047' : '#fb923c';
        pool.push(sp);
      }
    },

    ratchetStep() {
      const cap = this.getSelected();
      const ch = GameState.chain;
      if (!cap || cap.brakeEngaged) {
        GameEngine.showFeedback('⛨ RELEASE BRAKE TO RATCHET');
        SoundSystem.brakeToggle(true);
        return;
      }
      if (ch.tension >= ch.tensionLimit) {
        cap.tensionLimitHit = true;
        this.spawnRatchetSparks(cap, 6);
        SoundSystem.ratchetClank();
        GameEngine.showFeedback('⚠ TENSION LIMIT REACHED — EASE OR WAIT');
        return;
      }
      const toothAngle = (Math.PI * 2) / (cap.teethCount || 12);
      const stepAngle = -toothAngle * (1 - ch.tension * 0.35);
      cap.angle += stepAngle;
      cap.angularVelocity = -2.8 * (1 - ch.tension * 0.4);
      cap.pawlBounce = 1;
      cap.pawlLifted = false;
      ch.currentLength = clamp(ch.currentLength + stepAngle * 26 * cap.power, ch.minLength, ch.maxLength);
      ch.ratchetOffset += stepAngle * 2.2;
      SoundSystem.ratchetClick(1.15 + ch.tension * 0.45, ch.tension);
      TutorialSystem.recordRatchet();
      if (ch.tension > 0.5) this.spawnRatchetSparks(cap, 3);
      GameEngine.showFeedback(`⚙ RATCHET TOOTH • NODE ${cap.id}`);
    },

    adjustChain(deltaPx) {
      const cap = this.getSelected();
      const ch = GameState.chain;
      if (cap && cap.brakeEngaged) {
        GameEngine.showFeedback('⛨ BRAKE LOCKED — CANNOT ADJUST');
        return;
      }
      ch.currentLength = clamp(ch.currentLength + deltaPx, ch.minLength, ch.maxLength);
      if (cap) {
        cap.angle += deltaPx * 0.025;
      }
      ch.ratchetOffset += deltaPx * 0.05;
      SoundSystem.ratchetClick(deltaPx < 0 ? 1.2 : 0.85);
      SoundSystem.chainRattle(0.75);
      GameEngine.showFeedback(deltaPx < 0 ? '⚙ CHAIN SHORTENED' : '◀ CHAIN PAID OUT');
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
        const toothAngle = (Math.PI * 2) / (cap.teethCount || 12);

        if (cap.pawlBounce > 0) {
          cap.pawlBounce = Math.max(0, cap.pawlBounce - dt * 7.5);
        }

        // Tension limit check (prevents unlimited over-winding past structural limit)
        const atTensionLimit = chain.tension >= chain.tensionLimit;
        cap.tensionLimitHit = isSel && atTensionLimit && inp.haul;

        // Direct circular drag on selected capstan wheel (when actively dragged)
        let handledByDrag = false;
        if (isSel && inp.pointerDown && inp.pointerOnCapstan && !cap.brakeEngaged) {
          const curAngle = Math.atan2(inp.pointerY - cap.y, inp.pointerX - cap.x);
          let dAngle = curAngle - inp.prevPointerAngle;
          while (dAngle > Math.PI) dAngle -= Math.PI * 2;
          while (dAngle < -Math.PI) dAngle += Math.PI * 2;
          inp.prevPointerAngle = curAngle;
          if (Math.abs(dAngle) > 0.001) {
            handledByDrag = true;
            // Resist winding in further at tension limit
            const effectiveDAngle = (dAngle < 0 && atTensionLimit) ? dAngle * 0.1 : dAngle * (1 - chain.tension * 0.35);
            cap.pawlLifted = effectiveDAngle > 0;
            cap.angle += effectiveDAngle;
            chain.currentLength = clamp(
              chain.currentLength + effectiveDAngle * 24 * cap.power,
              chain.minLength,
              chain.maxLength
            );
            cap.angularVelocity = effectiveDAngle / Math.max(0.008, dt);
            if (effectiveDAngle < -0.025) TutorialSystem.recordRatchet();
          }
        }
        if (!handledByDrag) {
          const prevLifted = cap.pawlLifted;
          cap.pawlLifted = isSel && inp.slack && !cap.brakeEngaged;
          if (cap.pawlLifted && !prevLifted) {
            SoundSystem.pawlLift();
          }

          let driveTorque = 0;
          if (isSel && !cap.brakeEngaged) {
            if (inp.haul) {
              if (atTensionLimit) {
                driveTorque = 0;
              } else {
                // Mechanical torque scales against tension
                driveTorque -= 12.2 * (1 - chain.tension * 0.38);
              }
            }
            if (inp.slack) driveTorque += 10.8;
          }

          // Mechanical resistance from taut anchor chain & barge mass
          const baseFriction = 1.1;
          const chainResistance = chain.tension * (isSel ? 5.6 : 1.8);
          const maxHaulSpeed = lerp(5.4, 1.85, chain.tension);

          if (cap.brakeEngaged) {
            cap.angularVelocity *= Math.pow(0.0015, dt);
            cap.ratchetLocked = true;
          } else {
            cap.angularVelocity += (driveTorque + chainResistance) * dt;
            cap.angularVelocity *= Math.pow(0.04, dt);

            // One-way ratchet pawl lock: blocks backward unspooling unless Slack is held
            // or extreme surge tension (> 0.86) forces a pawl tooth slip!
            if (!cap.pawlLifted && cap.angularVelocity >= 0 && chain.tension <= 0.86) {
              cap.angularVelocity = 0;
              cap.ratchetLocked = true;
            } else {
              cap.ratchetLocked = false;
              if (!cap.pawlLifted && cap.angularVelocity > 0.25 && chain.tension > 0.86) {
                SoundSystem.chainRattle(1.2);
              }
            }

            cap.angularVelocity = clamp(cap.angularVelocity, -maxHaulSpeed, 5.5);
          }

          const deltaAngle = cap.angularVelocity * dt;
          cap.angle += deltaAngle;
          chain.currentLength = clamp(
            chain.currentLength + deltaAngle * 26 * cap.power,
            chain.minLength,
            chain.maxLength
          );
          if (Math.abs(cap.angularVelocity) > 0.35) {
            SoundSystem.capstanCreak(cap.angularVelocity);
            if (isSel && inp.slack && cap.angularVelocity > 0.35) {
              SoundSystem.chainRattle(1);
            }
          }
        }

        // Incremental toothed ratchet click & pawl bounce on each gear tooth boundary
        cap.ratchetAccumulator += Math.abs(cap.angularVelocity * dt);
        if (cap.ratchetAccumulator >= toothAngle) {
          cap.ratchetAccumulator %= toothAngle;
          cap.pawlBounce = 1;
          if (isSel || Math.abs(cap.angularVelocity) > 0.5) {
            if (cap.tensionLimitHit) {
              SoundSystem.ratchetClank();
              this.spawnRatchetSparks(cap, 4);
            } else {
              SoundSystem.ratchetClick(1 + chain.tension * 0.45, chain.tension);
              if (cap.angularVelocity < -0.3) TutorialSystem.recordRatchet();
              if (chain.tension > 0.52 && cap.angularVelocity < -0.5) {
                this.spawnRatchetSparks(cap, 2);
              }
            }
          }
        }

        // Track per-node wrapped drum coils & ratchet link animation offset
        const wrapContrib = clamp((chain.maxLength - chain.currentLength) / 140, 0, 4.5);
        cap.wrappedCoils = 1.2 + wrapContrib * 0.55 + Math.abs(cap.angle) * 0.08;
      }

      // Update ratchet friction sparks
      for (let i = GameState.ratchetSparks.length - 1; i >= 0; i--) {
        const sp = GameState.ratchetSparks[i];
        sp.life += dt;
        if (sp.life >= sp.maxLife) {
          ParticlePool.releaseAt('spark', GameState.ratchetSparks, i);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vy += 240 * dt;
      }

      // Advance animated link travel offset from total active rotation
      const selNode = this.getSelected();
      if (selNode) {
        chain.ratchetOffset += selNode.angularVelocity * dt * 2.2;
      }
      chain.wrappedCoils = clamp(1.2 + (chain.maxLength - chain.currentLength) / 115, 1, 6);

      this.refreshVisualStates();
    },
  };

  // =========================================================================
  // 6. Chain System (Dynamic Verlet Multi-Segment Anchor Chain Simulation)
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
      const ch = GameState.chain;
      const p0 = this.getCapstanAttach();
      const p1 = this.getBargeAttach();
      const count = ch.linkCount;
      ch.links = [];
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const x = lerp(p0.x, p1.x, t);
        const y = lerp(p0.y, p1.y, t);
        ch.links.push({ x, y, oldX: x, oldY: y });
      }

      // Initialize Verlet segments for each interconnecting node-to-node chain
      ch.interChains = [];
      const nodes = GameState.capstans;
      for (let idx = 0; idx < nodes.length; idx++) {
        const node = nodes[idx];
        if (node.linkedTo !== null && nodes[node.linkedTo]) {
          const target = nodes[node.linkedTo];
          const a = { x: node.x + node.radius * 0.65, y: node.y + 4 };
          const b = { x: target.x - target.radius * 0.72, y: target.y + 4 };
          const segs = 10;
          const pts = [];
          for (let j = 0; j <= segs; j++) {
            const u = j / segs;
            const px = lerp(a.x, b.x, u);
            const py = lerp(a.y, b.y, u);
            pts.push({ x: px, y: py, oldX: px, oldY: py });
          }
          ch.interChains.push({
            fromIdx: idx,
            toIdx: node.linkedTo,
            restLen: Math.hypot(b.x - a.x, b.y - a.y) * 1.08,
            links: pts,
          });
        }
      }
    },

    collideLinkWithEnvironment(pt) {
      let snagged = false;

      // 1. Left pier deck & rocky coastal wall boundary
      if (pt.x < 174 && pt.y > 326) {
        // Keep link on top of pier deck or seaward of pier face
        const dyTop = pt.y - 325;
        const dxSide = 175 - pt.x;
        if (dyTop < dxSide && pt.y < 346) {
          pt.y = 325;
        } else {
          pt.x = 175;
        }
      }

      // 2. Right rocky headland & shallow cove seabed floor
      if (pt.x > 844 && pt.y > 395) {
        pt.x = 844;
      }
      if (pt.y > 542) {
        pt.y = 542;
      }

      // 3. Environmental obstacles (buoys, submerged reefs, cycling lock gates)
      for (const obs of GameState.obstacles) {
        if (obs.type === 'buoy' || obs.type === 'reef') {
          const dx = pt.x - obs.x;
          const dy = pt.y - obs.y;
          const minR = obs.radius + 4;
          const dSq = dx * dx + dy * dy;
          if (dSq < minR * minR) {
            const d = Math.sqrt(dSq) || 0.001;
            pt.x = obs.x + (dx / d) * minR;
            pt.y = obs.y + (dy / d) * minR;
            snagged = true;
          }
        } else if (obs.type === 'gate') {
          const gateBottom = obs.y + obs.height - (obs.gateLift || 0);
          const gateLeft = obs.x - obs.width * 0.5 - 3;
          const gateRight = obs.x + obs.width * 0.5 + 3;
          if (pt.x > gateLeft && pt.x < gateRight && pt.y < gateBottom) {
            // Deflect chain beneath descending lock gate or to nearest face
            const distBot = gateBottom - pt.y;
            const distLeft = pt.x - gateLeft;
            const distRight = gateRight - pt.x;
            if (distBot <= distLeft && distBot <= distRight) {
              pt.y = gateBottom;
            } else if (distLeft < distRight) {
              pt.x = gateLeft;
            } else {
              pt.x = gateRight;
            }
            snagged = true;
          }
        }
      }

      return snagged;
    },

    collideSegmentWithEnvironment(a, b, pinStart, pinEnd) {
      let snagged = false;
      for (const obs of GameState.obstacles) {
        if (obs.type === 'buoy' || obs.type === 'reef') {
          const hit = PhysicsSystem.segmentVsCircle(a, b, { x: obs.x, y: obs.y, r: obs.radius + 3 });
          if (hit.hit) {
            const wA = pinStart ? 0 : (1 - hit.t);
            const wB = pinEnd ? 0 : hit.t;
            const norm = (wA + wB) || 1;
            a.x += hit.nx * hit.overlap * (wA / norm);
            a.y += hit.ny * hit.overlap * (wA / norm);
            b.x += hit.nx * hit.overlap * (wB / norm);
            b.y += hit.ny * hit.overlap * (wB / norm);
            snagged = true;
          }
        } else if (obs.type === 'gate') {
          const gateBottom = obs.y + obs.height - (obs.gateLift || 0);
          const gateRect = {
            x: obs.x - obs.width * 0.5 - 2,
            y: obs.y - obs.height,
            w: obs.width + 4,
            h: gateBottom - (obs.y - obs.height),
          };
          const hit = PhysicsSystem.segmentVsRect(a, b, gateRect);
          if (hit.hit) {
            if (!pinStart) {
              a.x += hit.nx * hit.overlap * 0.5;
              a.y += hit.ny * hit.overlap * 0.5;
            }
            if (!pinEnd) {
              b.x += hit.nx * hit.overlap * 0.5;
              b.y += hit.ny * hit.overlap * 0.5;
            }
            snagged = true;
          }
        }
      }
      return snagged;
    },

    update(dt) {
      const ch = GameState.chain;
      const safeDt = Math.max(0, Math.min(dt, 0.05));
      if (safeDt <= 0) return;

      const p0 = this.getCapstanAttach();
      const p1 = this.getBargeAttach();
      const count = ch.linkCount;
      if (ch.links.length !== count + 1) this.init();

      const current = WaterSystem.getEffectiveCurrent(GameState.elapsedTime);
      const maxSubDt = 1 / 60;
      const subSteps = Math.max(1, Math.ceil(safeDt / maxSubDt));
      const stepDt = safeDt / subSteps;
      const segLen = ch.currentLength / count;
      const wState = GameState.water;
      const sel = CapstanSystem.getSelected();
      const capNodes = GameState.capstans;

      let chainInEddy = false;
      let chainEddyStress = 0;
      let snags = 0;

      for (let sub = 0; sub < subSteps; sub++) {
        // 1. Frame-rate-independent Verlet integration for main anchor chain links
        chainInEddy = false;
        chainEddyStress = 0;
        for (let i = 1; i < count; i++) {
          const pt = ch.links[i];
          const velScale = pt.prevStepDt ? stepDt / pt.prevStepDt : 1;
          const vx = (pt.x - pt.oldX) * velScale;
          const vy = (pt.y - pt.oldY) * velScale;
          pt.oldX = pt.x;
          pt.oldY = pt.y;
          pt.prevStepDt = stepDt;

          const waterY = WaterSystem.getSurfaceY(pt.x);
          const submerged = pt.y > waterY;
          let baseDamp = submerged ? 0.88 : 0.96;
          const gravity = submerged ? 175 : 460;
          const currentPush = submerged ? current * 0.35 : 0;
          let eddyDispX = 0;
          let eddyDispY = 0;

          if (wState.eddiesActive && wState.eddies && wState.eddies.length) {
            for (const ed of wState.eddies) {
              if (!ed.active || ed.state !== 'active') continue;
              const dRad = ed.dangerRadius || ed.radius;
              const dx = pt.x - ed.x;
              const dy = pt.y - ed.y;
              const dSq = dx * dx + dy * dy;
              if (dSq < dRad * dRad) {
                chainInEddy = true;
                const d = Math.sqrt(dSq) || 1;
                const falloff = 1 - d / dRad;
                const rotDir = ed.direction ?? ed.dir ?? 1;
                const inten = ed.intensity ?? 1;
                const tx = -dy / d;
                const ty = dx / d;
                eddyDispX += (tx * rotDir * 28 + 18) * inten * falloff * stepDt;
                eddyDispY += (ty * rotDir * 22 + 12) * inten * falloff * stepDt;
                baseDamp *= 0.86;
                chainEddyStress = Math.max(chainEddyStress, 0.12 * inten);
              }
            }
          }

          const damping = Math.pow(baseDamp, stepDt * 60);
          const ratchetJitter =
            sel && Math.abs(sel.angularVelocity) > 0.35 && ch.tension > 0.25
              ? (Math.sin(GameState.elapsedTime * 42 + i) * 18 * ch.tension)
              : 0;

          pt.x += vx * damping + currentPush * stepDt * stepDt * 8 + eddyDispX;
          pt.y += vy * damping + (gravity + ratchetJitter) * stepDt * stepDt + eddyDispY;
        }

        // Segment-based sweep check against active eddy danger radii
        if (wState.eddiesActive && wState.eddies && wState.eddies.length) {
          for (const ed of wState.eddies) {
            if (!ed.active || ed.state !== 'active') continue;
            const dRad = ed.dangerRadius || ed.radius;
            for (let i = 0; i < count; i++) {
              const eHit = PhysicsSystem.segmentVsCircle(ch.links[i], ch.links[i + 1], { x: ed.x, y: ed.y, r: dRad });
              if (eHit.hit) {
                chainInEddy = true;
                chainEddyStress = Math.max(chainEddyStress, 0.12 * (ed.intensity ?? 1));
                break;
              }
            }
          }
        }

        // 2. Iterative distance constraint solver + environmental collisions
        snags = 0;
        const iterations = 12;
        for (let iter = 0; iter < iterations; iter++) {
          ch.links[0].x = p0.x;
          ch.links[0].y = p0.y;
          ch.links[count].x = p1.x;
          ch.links[count].y = p1.y;

          for (let i = 0; i < count; i++) {
            const a = ch.links[i];
            const b = ch.links[i + 1];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.hypot(dx, dy) || 0.0001;
            const diff = (dist - segLen) / dist;

            if (i === 0) {
              b.x -= dx * diff;
              b.y -= dy * diff;
            } else if (i + 1 === count) {
              a.x += dx * diff;
              a.y += dy * diff;
            } else {
              a.x += dx * diff * 0.5;
              a.y += dy * diff * 0.5;
              b.x -= dx * diff * 0.5;
              b.y -= dy * diff * 0.5;
            }
          }

          if (iter >= iterations - 3) {
            for (let i = 1; i < count; i++) {
              if (this.collideLinkWithEnvironment(ch.links[i]) && iter === iterations - 1) {
                snags += 1;
              }
            }
            for (let i = 0; i < count; i++) {
              const segSnag = this.collideSegmentWithEnvironment(
                ch.links[i],
                ch.links[i + 1],
                i === 0,
                i + 1 === count
              );
              if (segSnag && iter === iterations - 1) {
                snags += 1;
              }
            }
          }
        }

        // 3. Update interconnecting Verlet chains between capstan nodes
        for (const ic of ch.interChains) {
          const fromNode = capNodes[ic.fromIdx];
          const toNode = capNodes[ic.toIdx];
          if (!fromNode || !toNode) continue;
          const aPinX = fromNode.x + fromNode.radius * 0.65;
          const aPinY = fromNode.y + 4;
          const bPinX = toNode.x - toNode.radius * 0.72;
          const bPinY = toNode.y + 4;
          const segCount = ic.links.length - 1;
          const tautness = fromNode.brakeEngaged || toNode.brakeEngaged || ch.tension > 0.35 ? 0.98 : 1.07;
          const icSegLen = (Math.hypot(bPinX - aPinX, bPinY - aPinY) * tautness) / segCount;
          const icDamping = Math.pow(0.88, stepDt * 60);

          for (let j = 1; j < segCount; j++) {
            const p = ic.links[j];
            const velScale = p.prevStepDt ? stepDt / p.prevStepDt : 1;
            const vx = (p.x - p.oldX) * velScale * icDamping;
            const vy = (p.y - p.oldY) * velScale * icDamping;
            p.oldX = p.x;
            p.oldY = p.y;
            p.prevStepDt = stepDt;
            p.x += vx;
            p.y += vy + 320 * stepDt * stepDt;
          }
          for (let iter = 0; iter < 6; iter++) {
            ic.links[0].x = aPinX;
            ic.links[0].y = aPinY;
            ic.links[segCount].x = bPinX;
            ic.links[segCount].y = bPinY;
            for (let j = 0; j < segCount; j++) {
              const pA = ic.links[j];
              const pB = ic.links[j + 1];
              const dx = pB.x - pA.x;
              const dy = pB.y - pA.y;
              const d = Math.hypot(dx, dy) || 0.0001;
              const diff = (d - icSegLen) / d;
              if (j === 0) {
                pB.x -= dx * diff;
                pB.y -= dy * diff;
              } else if (j + 1 === segCount) {
                pA.x += dx * diff;
                pA.y += dy * diff;
              } else {
                pA.x += dx * diff * 0.5;
                pA.y += dy * diff * 0.5;
                pB.x -= dx * diff * 0.5;
                pB.y -= dy * diff * 0.5;
              }
            }
          }
        }
      }

      GameState.collisions.chainInEddy = chainInEddy;
      ch.snagCount = snags;
      GameState.collisions.chainSnags = snags;
      if (snags > 0) SoundSystem.chainRattle(1);

      let pathLen = 0;
      for (let i = 0; i < count; i++) {
        pathLen += Math.hypot(
          ch.links[i + 1].x - ch.links[i].x,
          ch.links[i + 1].y - ch.links[i].y
        );
      }
      const straightDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const effectiveStretch = Math.max(straightDist, pathLen * 0.99) - ch.currentLength;
      const snagBonus = (snags > 0 ? Math.min(0.25, snags * 0.05) : 0) + chainEddyStress;
      const targetTension =
        effectiveStretch > 0
          ? clamp(effectiveStretch / 42 + snagBonus, 0, 1)
          : snagBonus;
      ch.tension = lerp(ch.tension, targetTension, 1 - Math.exp(-12 * safeDt));
      if (ch.tension > 0.74) {
        SoundSystem.mechanicalStrain(ch.tension);
      }
    },
  };

  // =========================================================================
  // 7. Barge Movement & Buoyancy System
  // =========================================================================
  const BargeSystem = {
    reposition() {
      const b = GameState.barge;
      const lvl = LevelSystem.getCurrentLevel();
      const ch = GameState.chain;
      const lead = GameState.capstans[0] || GameState.capstan;

      b.x = lvl.startX;
      b.y = GameState.water.baseY - 12;
      b.vx = 0;
      b.vy = 0;
      b.angle = 0;
      b.angularVel = 0;
      b.dockedTime = 0;

      const dist = Math.hypot((b.x - b.width * 0.45) - (lead.x + lead.radius + 4), (b.y - 6) - (lead.y + 6));
      ch.currentLength = clamp(dist + 18, ch.minLength, ch.maxLength);
      ch.tension = 0;
      ch.snagCount = 0;
      ChainSystem.init();
      WaterSystem.disturb(b.x, 85, 48);
      SoundSystem.splash();
      GameEngine.showFeedback('↺ BARGE REPOSITIONED TO CHANNEL STAGING');
    },

    update(dt, time) {
      const b = GameState.barge;
      const ch = GameState.chain;
      const inp = GameState.input;
      const selCap = CapstanSystem.getSelected();

      // 1. Multi-station buoyancy approximation (bow, midship, stern)
      const bowX = b.x - b.width * 0.38;
      const midX = b.x;
      const sternX = b.x + b.width * 0.38;
      const bowWaterY = WaterSystem.getSurfaceY(bowX);
      const midWaterY = WaterSystem.getSurfaceY(midX);
      const sternWaterY = WaterSystem.getSurfaceY(sternX);
      const avgWaterY = (bowWaterY + midWaterY + sternWaterY) / 3;

      const trimLift = inp.trimUp ? -16 : inp.trimDown ? 12 : 0;
      const trimPitch = inp.trimUp ? -0.09 : inp.trimDown ? 0.08 : 0;
      const targetPitch = Math.atan2(sternWaterY - bowWaterY, sternX - bowX) + trimPitch;

      // Archimedes displaced draft + vertical water resistance damping
      const submergedDepth = b.y + 8 - (avgWaterY + trimLift);
      const archimedesLift = -submergedDepth * 30;
      const verticalWaterDrag = -b.vy * 4.8;
      const buoyancyForce = archimedesLift + verticalWaterDrag;

      // 2. Rotational inertia & hydrodynamic pitch damping
      const pitchTorque = (targetPitch - b.angle) * 20 - b.angularVel * 5.2;
      b.angularVel += (pitchTorque / b.inertia) * dt;
      b.angle = clamp(b.angle + b.angularVel * dt, -b.maxPitch, b.maxPitch);

      // 3. Environmental shifting current vector, wave slope momentum & water resistance
      const currentVec = WaterSystem.getCurrentVector(b.x, time);
      const waveSlope = (sternWaterY - bowWaterY) / (sternX - bowX);
      const waveSlopeForce = waveSlope * 62;
      const relVx = currentVec.x - b.vx;
      const relVy = currentVec.y - b.vy;
      const adv = GameState.advanced;
      const eddyResistMult = adv && adv.isAdvanced ? 1 + (adv.eddyResistance || 0) : 1;
      const skinFriction = relVx * b.linearDrag * eddyResistMult;
      const formDrag = relVx * Math.abs(relVx) * b.quadraticDrag;
      const hydrodynamicForceX = skinFriction + formDrag + waveSlopeForce;
      const hydrodynamicForceY = relVy * 0.45;

      // 4. Chain tension + capstan hauling force transfer
      let chainForceX = 0;
      let chainForceY = 0;
      if (!ch.snapped && ch.links.length >= 2) {
        const p0 = ChainSystem.getCapstanAttach();
        const p1 = ChainSystem.getBargeAttach();
        const lastPrev = ch.links[ch.links.length - 2];
        const segDx = p1.x - lastPrev.x;
        const segDy = p1.y - lastPrev.y;
        const segDist = Math.hypot(segDx, segDy) || 1;

        const directDx = p1.x - p0.x;
        const directDy = p1.y - p0.y;
        const directDist = Math.hypot(directDx, directDy) || 1;
        const stretch = directDist - ch.currentLength;

        if (stretch > 0 || ch.tension > 0.05) {
          const capstanBoost =
            selCap && selCap.angularVelocity < -0.2
              ? Math.abs(selCap.angularVelocity) * 2.2 * selCap.power
              : 0;
          const pull = Math.max(0, stretch) * 11.5 + ch.tension * 18 + capstanBoost;
          chainForceX = -(segDx / segDist) * pull;
          chainForceY = -(segDy / segDist) * pull * 0.22;
          b.angularVel += ((chainForceY * 0.0025 - ch.tension * 0.14) / b.inertia) * dt;
        }
      }

      // 5. Momentum integration (F = dp/dt) & realistic velocity clamping
      const netFx = hydrodynamicForceX + chainForceX;
      const netFy = buoyancyForce + hydrodynamicForceY + chainForceY;
      b.vx = clamp(b.vx + (netFx / b.mass) * dt, -b.maxSpeedX, b.maxSpeedX);
      b.vy = clamp(b.vy + (netFy / b.mass) * dt, -b.maxSpeedY, b.maxSpeedY);
      b.momentumX = b.mass * b.vx;
      b.momentumY = b.mass * b.vy;

      b.x += b.vx * dt;
      b.y = clamp(b.y + b.vy * dt, 260, 485);

      // Wake disturbance, bow foam, water lapping & stern funnel smoke plumes
      if (Math.abs(b.vx) > 22) {
        WaterSystem.disturb(b.x - b.width * 0.42, b.vx * 0.18 * dt, 24);
        if (Math.abs(b.vx) > 28) {
          SoundSystem.waterLap(clamp(Math.abs(b.vx) / 70, 0.4, 1.3));
        }
        if (Math.random() < 0.45) {
          const bowDir = b.vx < 0 ? -1 : 1;
          FxSystem.spawnFoam(b.x + bowDir * b.width * 0.44, WaterSystem.getSurfaceY(b.x) + 2, -b.vx * 0.25, 2);
        }
      }
      if (Math.random() < (Math.abs(b.vx) > 20 || GameState.input.haul ? 0.22 : 0.08)) {
        const stackX = b.x + b.width * 0.34 + 32;
        const stackY = b.y - b.height * 0.5 - 42;
        FxSystem.spawnSmoke(stackX, stackY, 1);
      }

      // Check berth zone dwell time via PhysicsSystem rectangular collision
      const dockHit = PhysicsSystem.rectVsRect(
        PhysicsSystem.getBargeRect(b),
        PhysicsSystem.getDockingZoneRect(b)
      );
      GameState.collisions.inDockingZone =
        dockHit.hit && b.x >= b.berthMinX && b.x <= b.berthMaxX;
      const inBerth =
        GameState.collisions.inDockingZone &&
        Math.abs(b.vx) < 28 &&
        !ch.snapped;

      if (inBerth) {
        if (!b._wasInBerth) SoundSystem.dockLock(false);
        b.dockedTime += dt;
        if (Math.random() < 0.25) {
          FxSystem.spawnDockSparks(b.x - b.width * 0.46, b.y - 10, 1);
        }
      } else {
        b.dockedTime = Math.max(0, b.dockedTime - dt * 0.8);
      }
      b._wasInBerth = inBerth;
    },
  };

  // =========================================================================
  // 8. Pressure Management System
  // =========================================================================
  const PressureSystem = {
    alarmTimer: 0,

    spawnSteam(x, y, count = 4) {
      const pool = GameState.pressure.steamParticles;
      for (let i = 0; i < count; i++) {
        const s = ParticlePool.acquire('steam', pool, 36);
        s.x = x + (Math.random() - 0.5) * 10;
        s.y = y;
        s.vx = (Math.random() - 0.5) * 35 - 15;
        s.vy = -(55 + Math.random() * 65);
        s.r = 4 + Math.random() * 6;
        s.life = 0;
        s.maxLife = 0.5 + Math.random() * 0.35;
        pool.push(s);
      }
    },

    update(dt) {
      const pr = GameState.pressure;
      const lvl = LevelSystem.getCurrentLevel();
      const ch = GameState.chain;
      const b = GameState.barge;
      const inp = GameState.input;
      const nodes = GameState.capstans.length ? GameState.capstans : [GameState.capstan];
      const selectedIdx = GameState.selectedCapstanIndex;

      if (pr.ventCooldown > 0) pr.ventCooldown = Math.max(0, pr.ventCooldown - dt);

      // Physical stress contributors:
      // 1) Capstan resistance, 2) Chain tension + snags, 3) Barge weight/mass, 4) Seaward current + moon-tide eddy resistance
      const adv = GameState.advanced;
      const selected = CapstanSystem.getSelected();
      if (adv && adv.isAdvanced) {
        if (inp.haul && selected && !selected.brakeEngaged) {
          adv.consecutiveNodeTime += dt;
        } else {
          adv.consecutiveNodeTime = Math.max(0, adv.consecutiveNodeTime - dt * 1.4);
        }
        adv.loadConcentration = 1 + clamp((adv.consecutiveNodeTime - 1.2) * 0.3, 0, 0.75);
      } else if (adv) {
        adv.loadConcentration = 1;
      }

      const cVec = WaterSystem.getCurrentVector(b.x, GameState.elapsedTime);
      const massFactor = b.mass / 2.2;
      const cols = GameState.collisions;
      const eddyLoadFactor = adv && adv.eddyResistance ? adv.eddyResistance * 0.45 : 0;
      const currentStress = 0.8 + clamp(Math.max(0, cVec.x) / 36, 0, 0.75) + eddyLoadFactor;
      const tensionStress = ch.tension * 1.15 + ch.snagCount * 0.06;
      const eddyDirectPressure =
        (cols.inEddy ? 14 * (cols.eddyIntensity || 1) : 0) +
        (cols.chainInEddy ? 9 : 0);

      let maxNodePressure = 0;
      for (let i = 0; i < nodes.length; i++) {
        const cap = nodes[i];
        const isSel = i === selectedIdx;

        const capstanResistance = isSel && inp.haul && !cap.brakeEngaged
          ? (0.42 + Math.abs(cap.angularVelocity) * 0.04)
          : 0;
        const brakeStrain = cap.brakeEngaged ? ch.tension * 0.25 : 0;
        const singleNodeHeatMult = isSel && adv && adv.isAdvanced ? adv.loadConcentration : 1;

        // Pressure increases from capstan resistance, chain tension, barge weight, current, and eddy capture
        const build =
          (capstanResistance * (0.65 + tensionStress) * singleNodeHeatMult + brakeStrain) *
          massFactor *
          currentStress *
          lvl.pressureBuildRate +
          (isSel ? eddyDirectPressure : 0);

        // Pressure decreases when releasing the ratchet (Slack / pawl lifted), idling, or redistributing load to another node
        let cool = 6;
        if (!isSel) {
          // Redistributed offloaded nodes shed thermal/hydraulic load rapidly
          cool = adv && adv.isAdvanced ? 28 : 22;
        } else if (inp.slack && !cap.brakeEngaged) {
          // Releasing the ratchet pawl relieves pressure quickly
          cool = 26;
        } else if (!inp.haul) {
          // Idle cooling when not actively cranking (damped while trapped in a moon-tide eddy)
          cool = cols.inEddy || cols.chainInEddy ? 6 : 15;
        }

        const rawPressure = (cap.pressure || 0) + (build - cool) * dt;

        // End attempt immediately when pressure exceeds the critical redline (> 100%)
        if (rawPressure > pr.redline) {
          cap.pressure = pr.max;
          pr.value = pr.max;
          pr.needleValue = pr.max;
          ch.snapped = true;
          SoundSystem.ratchetClank();
          PhysicsSystem.triggerShake(0.35, 8);
          GameState.failReason = `Capstan ${cap.id} (${cap.name}) exceeded the critical redline pressure!`;
          GameEngine.triggerGameOver();
          return;
        }

        cap.pressure = clamp(rawPressure, 0, pr.max);

        // Active Pressure Vent on selected capstan
        if (isSel && inp.vent && cap.pressure > 2) {
          cap.pressure = Math.max(0, cap.pressure - 56 * dt);
          if (Math.random() < 0.45) {
            this.spawnSteam(cap.x - cap.radius - 6, cap.y - 16, 2);
          }
          if (pr.ventCooldown <= 0) {
            SoundSystem.ventSteam();
            pr.ventCooldown = 0.22;
          }
        }

        if (cap.pressure > maxNodePressure) maxNodePressure = cap.pressure;
      }

      pr.value = selected ? selected.pressure : maxNodePressure;
      // Smooth mechanical needle damping
      pr.needleValue = lerp(pr.needleValue, pr.value, clamp(dt * 10, 0, 1));

      // Recommend coolest standby capstan when active node heats past 58% on advanced stages
      if (adv && adv.isAdvanced && nodes.length >= 4 && selected && selected.pressure >= 58) {
        let bestIdx = -1;
        let lowestP = 999;
        for (let i = 0; i < nodes.length; i++) {
          if (i !== selectedIdx && nodes[i].pressure < lowestP) {
            lowestP = nodes[i].pressure;
            bestIdx = i;
          }
        }
        adv.recommendedNodeIndex = bestIdx;
      } else if (adv) {
        adv.recommendedNodeIndex = -1;
      }

      // Warning animations and sounds when approaching critical limit (>= 60% warn, >= 82% critical)
      if (pr.value >= pr.warnMax || maxNodePressure >= pr.warnMax) {
        pr.warningPulse = (pr.warningPulse + dt * 7.5) % (Math.PI * 2);
        this.alarmTimer += dt;
        const interval = maxNodePressure >= 94 ? 0.24 : 0.44;
        if (this.alarmTimer >= interval) {
          this.alarmTimer = 0;
          SoundSystem.alarmBeep();
          const hot = nodes.find((n) => n.pressure >= pr.warnMax) || selected;
          if (hot) this.spawnSteam(hot.x - hot.radius - 6, hot.y - 16, 2);
        }
      } else if (pr.value >= pr.safeMax) {
        pr.warningPulse = (pr.warningPulse + dt * 3.5) % (Math.PI * 2);
      } else {
        pr.warningPulse = 0;
      }

      CapstanSystem.refreshVisualStates();

      // Update steam particles
      for (let i = pr.steamParticles.length - 1; i >= 0; i--) {
        const s = pr.steamParticles[i];
        s.life += dt;
        if (s.life >= s.maxLife) {
          ParticlePool.releaseAt('steam', pr.steamParticles, i);
          continue;
        }
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.r += 14 * dt;
      }
    },
  };

  // =========================================================================
  // 9. Physics & Comprehensive Custom Collision Detection System
  // =========================================================================
  const PhysicsSystem = {
    triggerShake(dur, mag) {
      GameState.camera.shakeTime = GameState.elapsedTime + dur;
      GameState.camera.shakeMag = mag;
    },

    // --- Custom Collision Primitives ---
    rectVsRect(a, b) {
      const aCx = a.x + a.w * 0.5;
      const aCy = a.y + a.h * 0.5;
      const bCx = b.x + b.w * 0.5;
      const bCy = b.y + b.h * 0.5;
      const dx = aCx - bCx;
      const dy = aCy - bCy;
      const ox = (a.w + b.w) * 0.5 - Math.abs(dx);
      const oy = (a.h + b.h) * 0.5 - Math.abs(dy);
      if (ox <= 0 || oy <= 0) return { hit: false, overlapX: 0, overlapY: 0, nx: 0, ny: 0, mtvX: 0, mtvY: 0 };
      if (ox < oy) {
        const nx = dx >= 0 ? 1 : -1;
        return { hit: true, overlapX: ox, overlapY: oy, nx, ny: 0, mtvX: nx * ox, mtvY: 0 };
      }
      const ny = dy >= 0 ? 1 : -1;
      return { hit: true, overlapX: ox, overlapY: oy, nx: 0, ny, mtvX: 0, mtvY: ny * oy };
    },

    circleVsCircle(c1, c2) {
      const dx = c1.x - c2.x;
      const dy = c1.y - c2.y;
      const rSum = c1.r + c2.r;
      const dSq = dx * dx + dy * dy;
      if (dSq >= rSum * rSum) return { hit: false, overlap: 0, nx: 0, ny: 0 };
      const d = Math.sqrt(dSq) || 0.0001;
      return { hit: true, overlap: rSum - d, nx: dx / d, ny: dy / d };
    },

    circleVsRect(c, rect) {
      const closestX = clamp(c.x, rect.x, rect.x + rect.w);
      const closestY = clamp(c.y, rect.y, rect.y + rect.h);
      const dx = c.x - closestX;
      const dy = c.y - closestY;
      const dSq = dx * dx + dy * dy;
      if (dSq >= c.r * c.r) return { hit: false, overlap: 0, nx: 0, ny: 0, closestX, closestY };
      const d = Math.sqrt(dSq) || 0.0001;
      return { hit: true, overlap: c.r - d, nx: dx / d, ny: dy / d, closestX, closestY };
    },

    closestPointOnSegment(ax, ay, bx, by, px, py) {
      const abx = bx - ax;
      const aby = by - ay;
      const lenSq = abx * abx + aby * aby;
      if (lenSq < 1e-6) return { x: ax, y: ay, t: 0 };
      const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
      return { x: ax + abx * t, y: ay + aby * t, t };
    },

    segmentVsCircle(a, b, circle) {
      const cp = this.closestPointOnSegment(a.x, a.y, b.x, b.y, circle.x, circle.y);
      const dx = cp.x - circle.x;
      const dy = cp.y - circle.y;
      const dSq = dx * dx + dy * dy;
      if (dSq >= circle.r * circle.r) return { hit: false, overlap: 0, nx: 0, ny: 0, t: cp.t };
      const d = Math.sqrt(dSq) || 0.0001;
      return { hit: true, overlap: circle.r - d, nx: dx / d, ny: dy / d, t: cp.t };
    },

    segmentVsRect(a, b, rect) {
      // Sample midpoint and endpoints for segment-vs-AABB resolution
      let deepest = { hit: false, overlap: 0, nx: 0, ny: 0 };
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        const px = lerp(a.x, b.x, u);
        const py = lerp(a.y, b.y, u);
        if (px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h) {
          const dLeft = px - rect.x;
          const dRight = rect.x + rect.w - px;
          const dTop = py - rect.y;
          const dBot = rect.y + rect.h - py;
          const minD = Math.min(dLeft, dRight, dTop, dBot);
          if (minD > deepest.overlap) {
            let nx = 0;
            let ny = 0;
            if (minD === dLeft) nx = -1;
            else if (minD === dRight) nx = 1;
            else if (minD === dTop) ny = -1;
            else ny = 1;
            deepest = { hit: true, overlap: minD, nx, ny };
          }
        }
      }
      return deepest;
    },

    polygonVsPolygon(polyA, polyB) {
      // Separating Axis Theorem (SAT) for convex 2D polygons
      let minOverlap = Infinity;
      let bestAxis = { x: 0, y: 0 };

      const testAxes = (poly) => {
        for (let i = 0; i < poly.length; i++) {
          const p1 = poly[i];
          const p2 = poly[(i + 1) % poly.length];
          const ex = p2.x - p1.x;
          const ey = p2.y - p1.y;
          const len = Math.hypot(ex, ey) || 1;
          const ax = -ey / len;
          const ay = ex / len;

          let minA = Infinity;
          let maxA = -Infinity;
          for (const v of polyA) {
            const proj = v.x * ax + v.y * ay;
            if (proj < minA) minA = proj;
            if (proj > maxA) maxA = proj;
          }

          let minB = Infinity;
          let maxB = -Infinity;
          for (const v of polyB) {
            const proj = v.x * ax + v.y * ay;
            if (proj < minB) minB = proj;
            if (proj > maxB) maxB = proj;
          }

          const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
          if (overlap <= 0) return false;
          if (overlap < minOverlap) {
            minOverlap = overlap;
            bestAxis = { x: ax, y: ay };
          }
        }
        return true;
      };

      if (!testAxes(polyA) || !testAxes(polyB)) {
        return { hit: false, overlap: 0, nx: 0, ny: 0, mtvX: 0, mtvY: 0 };
      }

      // Orient normal from polyB toward polyA (zero-alloc scalar centroids)
      let axSum = 0;
      let aySum = 0;
      for (let i = 0; i < polyA.length; i++) {
        axSum += polyA[i].x;
        aySum += polyA[i].y;
      }
      let bxSum = 0;
      let bySum = 0;
      for (let i = 0; i < polyB.length; i++) {
        bxSum += polyB[i].x;
        bySum += polyB[i].y;
      }
      const cAx = axSum / polyA.length;
      const cAy = aySum / polyA.length;
      const cBx = bxSum / polyB.length;
      const cBy = bySum / polyB.length;
      if ((cAx - cBx) * bestAxis.x + (cAy - cBy) * bestAxis.y < 0) {
        bestAxis.x = -bestAxis.x;
        bestAxis.y = -bestAxis.y;
      }

      return {
        hit: true,
        overlap: minOverlap,
        nx: bestAxis.x,
        ny: bestAxis.y,
        mtvX: bestAxis.x * minOverlap,
        mtvY: bestAxis.y * minOverlap,
      };
    },

    _rockyBoundaryPolys: [
      [
        { x: 0, y: 332 },
        { x: 165, y: 332 },
        { x: 165, y: 600 },
        { x: 0, y: 600 },
      ],
      [
        { x: 880, y: 360 },
        { x: 960, y: 338 },
        { x: 960, y: 600 },
        { x: 874, y: 600 },
      ],
    ],
    _bargePolyScratch: [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ],

    // --- Shape Helpers ---
    getBargeRect(b) {
      const hw = b.width * 0.46;
      const hh = b.height * 0.44;
      return { x: b.x - hw, y: b.y - hh, w: hw * 2, h: hh * 2 };
    },

    getBargePolygon(b, out = null) {
      const hw = b.width * 0.48;
      const hh = b.height * 0.45;
      const cos = Math.cos(b.angle);
      const sin = Math.sin(b.angle);
      const target = out || [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 0, y: 0 },
      ];
      const lx0 = -hw, ly0 = -hh;
      const lx1 = hw, ly1 = -hh;
      const lx2 = hw - 14, ly2 = hh;
      const lx3 = -hw + 16, ly3 = hh;
      target[0].x = b.x + lx0 * cos - ly0 * sin;
      target[0].y = b.y + lx0 * sin + ly0 * cos;
      target[1].x = b.x + lx1 * cos - ly1 * sin;
      target[1].y = b.y + lx1 * sin + ly1 * cos;
      target[2].x = b.x + lx2 * cos - ly2 * sin;
      target[2].y = b.y + lx2 * sin + ly2 * cos;
      target[3].x = b.x + lx3 * cos - ly3 * sin;
      target[3].y = b.y + lx3 * sin + ly3 * cos;
      return target;
    },

    getDockingZoneRect(b) {
      return {
        x: b.berthMinX - 48,
        y: 290,
        w: (b.berthMaxX - b.berthMinX) + 96,
        h: 120,
      };
    },

    getRockyBoundaryPolygons() {
      return this._rockyBoundaryPolys;
    },

    update(dt, time) {
      const b = GameState.barge;
      const cols = GameState.collisions;
      cols.rockContact = false;
      cols.inEddy = false;
      cols.eddyStrength = 0;

      // 1. Barge vs. Designated Docking Zone (Rectangular collision)
      const bargeRect = this.getBargeRect(b);
      const berthRect = this.getDockingZoneRect(b);
      const dockOverlap = this.rectVsRect(bargeRect, berthRect);
      cols.inDockingZone =
        dockOverlap.hit &&
        b.x >= b.berthMinX &&
        b.x <= b.berthMaxX;

      // 2. Barge Hull Polygon vs. Rocky Coastal Boundaries (SAT Polygon collision + separation)
      const bargePoly = this.getBargePolygon(b, this._bargePolyScratch);
      const rockPolys = this.getRockyBoundaryPolygons();
      for (let rIdx = 0; rIdx < rockPolys.length; rIdx++) {
        const sat = this.polygonVsPolygon(bargePoly, rockPolys[rIdx]);
        if (sat.hit) {
          cols.rockContact = true;
          cols.lastContactType = rIdx === 0 ? 'pier_rock' : 'headland_rock';
          b.x += sat.mtvX;
          b.y += sat.mtvY * 0.4;
          const vn = b.vx * sat.nx + b.vy * sat.ny;
          if (vn < 0) {
            if (rIdx === 0 && b.vx < -48) {
              const impact = Math.abs(b.vx);
              b.hullIntegrity = Math.max(0, b.hullIntegrity - Math.round(impact * 0.25));
              SoundSystem.metalImpact(clamp(impact / 70, 0.7, 1.5));
              SoundSystem.collision();
              this.triggerShake(0.22, 6);
              WaterSystem.disturb(b.x - b.width * 0.45, 80, 40);
            } else if (rIdx === 1 && b.vx > 24) {
              SoundSystem.splash();
              WaterSystem.disturb(872, 65, 34);
            }
            b.vx -= (1.35 * vn) * sat.nx;
          }
        }
      }

      // Hard safety channel clamps for stable physics
      const dockEdgeX = 165;
      if (b.x - b.width * 0.5 < dockEdgeX) {
        b.x = dockEdgeX + b.width * 0.5;
        if (b.vx < 0) b.vx = Math.abs(b.vx) * 0.35;
      }
      const rightChannelBound = 880;
      if (b.x + b.width * 0.5 > rightChannelBound) {
        b.x = rightChannelBound - b.width * 0.5;
        if (b.vx > 0) b.vx = -Math.abs(b.vx) * 0.3;
      }

      // 3. Barge vs. Moon-Tide Eddies (Circular vs. Rectangular interaction)
      const updatedRect = this.getBargeRect(b);
      cols.eddyIntensity = 0;
      if (GameState.advanced) GameState.advanced.eddyResistance = 0;
      for (const eddy of GameState.water.eddies) {
        if (!eddy.active || eddy.state !== 'active') continue;
        const dRad = eddy.dangerRadius || eddy.radius;
        const eddyHit = this.circleVsRect({ x: eddy.x, y: eddy.y, r: dRad }, updatedRect);
        if (eddyHit.hit) {
          const rotDir = eddy.direction ?? eddy.dir ?? 1;
          const inten = eddy.intensity ?? 1;
          cols.inEddy = true;
          cols.eddyStrength = eddy.strength;
          cols.eddyIntensity = Math.max(cols.eddyIntensity, inten);
          cols.lastContactType = eddy.moving ? 'receding_moon_eddy' : 'tidepool_eddy';

          // Apply additional hydrodynamic drag, swirl displacement, and pitch torque
          const dragDecay = Math.max(0, 1 - 1.35 * inten * dt);
          b.vx *= dragDecay;
          const dispPush = eddy.moving ? Math.abs(eddy.strength) * 0.95 : rotDir * eddy.strength * 0.58;
          b.vx += dispPush * dt;
          b.vy += Math.sin(time * 5.2 + eddy.x) * (eddy.moving ? 22 : 14) * inten * dt;
          b.angularVel += rotDir * (eddy.moving ? 0.46 : 0.28) * inten * dt;
          if (GameState.advanced) {
            GameState.advanced.eddyResistance = clamp(
              GameState.advanced.eddyResistance + eddy.strength * 0.025 * inten,
              0,
              0.9
            );
          }
          if (Math.random() < 0.1) {
            WaterSystem.spawnRipple(eddy.x + (Math.random() - 0.5) * 20, eddy.y - 6, 24);
          }
        }
      }

      // 4. Capstan Node vs. Capstan Node Clearance Check (Circular collision)
      let capTouches = 0;
      for (let i = 0; i < GameState.capstans.length; i++) {
        for (let j = i + 1; j < GameState.capstans.length; j++) {
          const cA = GameState.capstans[i];
          const cB = GameState.capstans[j];
          const cHit = this.circleVsCircle(
            { x: cA.x, y: cA.y, r: cA.radius },
            { x: cB.x, y: cB.y, r: cB.radius }
          );
          if (cHit.hit) capTouches++;
        }
      }
      cols.capstanContacts = capTouches;

      // 5. Environmental Obstacles (Buoys, Reefs, Cycling Lock Gates)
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
          // Oscillating vertical lock gate (Rectangular collision)
          const cycle = (Math.sin((time / obs.period) * Math.PI * 2 + obs.phase) + 1) * 0.5;
          obs.gateLift = cycle * 95;
          const gateBottom = obs.y + obs.height - obs.gateLift;
          const gateRect = {
            x: obs.x - obs.width * 0.5,
            y: obs.y - obs.gateLift,
            w: obs.width,
            h: obs.height,
          };
          const gateHit = this.rectVsRect(this.getBargeRect(b), gateRect);
          if (gateHit.hit && (b.y - bargeHalfH) < gateBottom) {
            cols.lastContactType = 'lock_gate';
            b.x += gateHit.mtvX;
            b.y += gateHit.mtvY * 0.2;

            if (obs.hitCooldown <= 0) {
              obs.hitCooldown = 0.65;
              b.hullIntegrity = Math.max(0, b.hullIntegrity - 16);
              GameState.pressure.value = clamp(GameState.pressure.value + 16, 0, 100);
              SoundSystem.metalImpact(1.25);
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
      const rect = { x: b.x - halfW, y: b.y - halfH, w: halfW * 2, h: halfH * 2 };
      const hit = this.circleVsRect({ x: obs.x, y: obs.y, r: obs.radius }, rect);

      if (hit.hit) {
        GameState.collisions.lastContactType = obs.type;
        // Separate barge outward along collision normal
        b.x -= hit.nx * hit.overlap;
        b.y -= hit.ny * hit.overlap * 0.5;

        if (obs.hitCooldown <= 0) {
          obs.hitCooldown = 0.75;
          b.hullIntegrity = Math.max(0, b.hullIntegrity - hullDmg);
          GameState.pressure.value = clamp(GameState.pressure.value + pressureSpike, 0, 100);
          if (obs.type === 'buoy') {
            SoundSystem.metalImpact(0.85);
          } else {
            SoundSystem.collision();
          }
          this.triggerShake(0.2, 5);
          WaterSystem.disturb(obs.x, 75, 34);
          b.vx = -b.vx * 0.4 - hit.nx * 42;
        }
      }
    },
  };

  // =========================================================================
  // 10. Player Interaction / Input System
  // =========================================================================
  const InputSystem = {
    canvas: null,
    holdButtons: [],

    resetInput() {
      const inp = GameState.input;
      inp.haul = false;
      inp.slack = false;
      inp.vent = false;
      inp.trimUp = false;
      inp.trimDown = false;
      inp.brakeToggleQueued = false;
      inp.pointerDown = false;
      inp.pointerOnCapstan = false;
      inp.hoverCapstanIndex = -1;
      for (const btn of this.holdButtons) {
        if (btn && btn.classList) btn.classList.remove('active');
      }
    },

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
        } else if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
          if (GameState.status === 'playing') e.preventDefault();
          GameState.input.trimUp = true;
        } else if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
          if (GameState.status === 'playing') e.preventDefault();
          GameState.input.trimDown = true;
        } else if (e.key === 'v' || e.key === 'V' || e.key === 'Shift') {
          GameState.input.vent = true;
        } else if (e.key === 'b' || e.key === 'B') {
          if (!e.repeat && GameState.status === 'playing') {
            GameState.input.brakeToggleQueued = true;
          }
        } else if ((e.key === 'f' || e.key === 'F') && !e.repeat) {
          if (GameState.status === 'playing') {
            CapstanSystem.ratchetStep();
            GameEngine.syncHUD();
          }
        } else if ((e.key === '[' || e.key === '-') && GameState.status === 'playing') {
          CapstanSystem.adjustChain(-14);
          GameEngine.syncHUD();
        } else if ((e.key === ']' || e.key === '=') && GameState.status === 'playing') {
          CapstanSystem.adjustChain(14);
          GameEngine.syncHUD();
        } else if ((e.key === 't' || e.key === 'T') && !e.repeat) {
          if (GameState.status === 'playing') {
            BargeSystem.reposition();
            GameEngine.pulseControl('ctrl-reposition');
            GameEngine.syncHUD();
          }
        } else if ((e.key === 'Tab' || e.key === 'e' || e.key === 'E') && !e.repeat) {
          if (GameState.status === 'playing') {
            e.preventDefault();
            CapstanSystem.cycleNode(1);
            const sel = CapstanSystem.getSelected();
            GameEngine.showFeedback(`◎ SELECTED NODE ${sel.id}: ${sel.name.toUpperCase()}`);
            GameEngine.pulseControl('ctrl-switch');
            GameEngine.syncHUD();
          }
        } else if ((e.key === 'q' || e.key === 'Q') && !e.repeat) {
          if (GameState.status === 'playing') {
            CapstanSystem.cycleNode(-1);
            const sel = CapstanSystem.getSelected();
            GameEngine.showFeedback(`◎ SELECTED NODE ${sel.id}: ${sel.name.toUpperCase()}`);
            GameEngine.pulseControl('ctrl-switch');
            GameEngine.syncHUD();
          }
        } else if (['1', '2', '3', '4'].includes(e.key) && !e.repeat) {
          const idx = Number(e.key) - 1;
          if (GameState.status === 'playing' && idx < GameState.capstans.length) {
            CapstanSystem.selectNode(idx);
            const sel = CapstanSystem.getSelected();
            GameEngine.showFeedback(`◎ SELECTED NODE ${sel.id}: ${sel.name.toUpperCase()}`);
            GameEngine.pulseControl('ctrl-switch');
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

      window.addEventListener('blur', () => {
        this.resetInput();
      });

      window.addEventListener('keyup', (e) => {
        if (e.key === 'd' || e.key === 'D' || e.key === 'ArrowRight' || e.key === ' ') {
          GameState.input.haul = false;
        } else if (e.key === 'a' || e.key === 'A' || e.key === 'ArrowLeft') {
          GameState.input.slack = false;
        } else if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
          GameState.input.trimUp = false;
        } else if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
          GameState.input.trimDown = false;
        } else if (e.key === 'v' || e.key === 'V' || e.key === 'Shift') {
          GameState.input.vent = false;
        }
      });

      // Direct pointer/touch cranking, hover highlight & node selection on the 960x600 canvas
      const findCapstanHit = (pt) => {
        let hitIdx = -1;
        let hitDist = Infinity;
        GameState.capstans.forEach((node, idx) => {
          const d = Math.hypot(pt.x - node.x, pt.y - node.y);
          if (d <= node.radius + 22 && d < hitDist) {
            hitDist = d;
            hitIdx = idx;
          }
        });
        return hitIdx;
      };

      const onPointerDown = (clientX, clientY) => {
        if (GameState.status !== 'playing') return;
        const pt = this.toLogicalPoint(clientX, clientY);
        GameState.input.pointerDown = true;
        GameState.input.pointerX = pt.x;
        GameState.input.pointerY = pt.y;

        const hitIdx = findCapstanHit(pt);
        if (hitIdx !== -1) {
          if (hitIdx !== GameState.selectedCapstanIndex) {
            CapstanSystem.selectNode(hitIdx);
            const sel = CapstanSystem.getSelected();
            GameEngine.showFeedback(`◎ SELECTED NODE ${sel.id}: ${sel.name.toUpperCase()}`);
            GameEngine.pulseControl('ctrl-switch');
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
        const pt = this.toLogicalPoint(clientX, clientY);
        GameState.input.hoverCapstanIndex = GameState.status === 'playing' ? findCapstanHit(pt) : -1;
        if (!GameState.input.pointerDown) return;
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
      canvas.addEventListener('pointerleave', () => {
        GameState.input.hoverCapstanIndex = -1;
      });
      canvas.addEventListener('pointerup', onPointerUp);
      canvas.addEventListener('pointercancel', onPointerUp);

      // Mouse wheel fine chain adjustment
      canvas.addEventListener('wheel', (e) => {
        if (GameState.status !== 'playing') return;
        e.preventDefault();
        CapstanSystem.adjustChain(e.deltaY > 0 ? 12 : -12);
        GameEngine.syncHUD();
      }, { passive: false });

      // Hold-button bindings for mobile & desktop Control Deck
      this.bindHoldButton('ctrl-haul', 'haul');
      this.bindHoldButton('ctrl-slack', 'slack');
      this.bindHoldButton('ctrl-vent', 'vent');
      this.bindHoldButton('ctrl-trim-up', 'trimUp');
      this.bindHoldButton('ctrl-trim-down', 'trimDown');

      document.getElementById('ctrl-brake').addEventListener('click', () => {
        if (GameState.status === 'playing') {
          GameState.input.brakeToggleQueued = true;
          GameEngine.showFeedback('⛨ RATCHET BRAKE TOGGLED');
        }
      });

      document.getElementById('ctrl-switch').addEventListener('click', () => {
        if (GameState.status === 'playing') {
          CapstanSystem.cycleNode(1);
          const sel = CapstanSystem.getSelected();
          GameEngine.showFeedback(`◎ SELECTED NODE ${sel.id}: ${sel.name.toUpperCase()}`);
          GameEngine.pulseControl('ctrl-switch');
          GameEngine.syncHUD();
        }
      });

      document.getElementById('ctrl-reposition').addEventListener('click', () => {
        if (GameState.status === 'playing') {
          BargeSystem.reposition();
          GameEngine.pulseControl('ctrl-reposition');
          GameEngine.syncHUD();
        }
      });
    },

    bindHoldButton(id, inputField) {
      const btn = document.getElementById(id);
      if (!btn) return;
      this.holdButtons.push(btn);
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
    _sprites: Object.create(null),

    getOrBuildSprite(key, width, height, drawFn) {
      if (this._sprites[key]) return this._sprites[key];
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
      const offCanvas = document.createElement('canvas');
      if (!offCanvas || typeof offCanvas.getContext !== 'function') return null;
      offCanvas.width = width;
      offCanvas.height = height;
      const offCtx = offCanvas.getContext('2d');
      if (!offCtx) return null;
      drawFn(offCtx);
      this._sprites[key] = offCanvas;
      return offCanvas;
    },

    invalidateCaches() {
      this._sprites = Object.create(null);
    },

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
      this.drawTutorialWorldIndicators(ctx, t);
      this.drawCanvasHUD(ctx);

      ctx.restore();
    },

    _drawStaticSkyAndSeabed(ctx) {
      const baseY = GameState.water.baseY;
      // Twilight-to-dawn sheltered cove sky
      const sky = ctx.createLinearGradient(0, 0, 0, baseY + 25);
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
      ctx.fillRect(0, 0, LOGICAL_WIDTH, baseY + 40);

      // Soft celestial disc peeking above the distant headland
      ctx.fillStyle = 'rgba(254, 243, 199, 0.85)';
      ctx.beginPath();
      ctx.arc(sunX, sunY - 45, 22, 0, Math.PI * 2);
      ctx.fill();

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

      // Soft atmospheric cove mist hugging the distant waterline
      const mistGrad = ctx.createLinearGradient(0, 315, 0, 395);
      mistGrad.addColorStop(0, 'rgba(186, 230, 253, 0)');
      mistGrad.addColorStop(1, 'rgba(186, 230, 253, 0.14)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(0, 315, LOGICAL_WIDTH, 80);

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

      // Submerged static rock formations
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

        ctx.strokeStyle = 'rgba(94, 234, 212, 0.18)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(f.x - f.w * 0.6, f.y - f.h * 0.18);
        ctx.lineTo(f.x - f.w * 0.15, f.y - f.h * 0.58);
        ctx.lineTo(f.x + f.w * 0.42, f.y - f.h * 0.34);
        ctx.stroke();
      }
    },

    drawSkyAndBackdrop(ctx, t) {
      const sprite = typeof ctx.drawImage === 'function'
        ? this.getOrBuildSprite('skyBackdrop', LOGICAL_WIDTH, LOGICAL_HEIGHT, (o) => this._drawStaticSkyAndSeabed(o))
        : null;
      if (sprite) {
        ctx.drawImage(sprite, 0, 0);
      } else {
        this._drawStaticSkyAndSeabed(ctx);
      }

      // Volumetric diagonal light shafts across the cove (animated)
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

      // Tiny cove beacon light on distant bluff (animated pulse)
      const beaconPulse = 0.65 + 0.35 * Math.sin(t * 2.4);
      ctx.fillStyle = `rgba(251, 191, 36, ${0.4 * beaconPulse})`;
      ctx.beginPath();
      ctx.arc(858, 220, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(858, 220, 3.5, 0, Math.PI * 2);
      ctx.fill();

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
      // Swaying underwater kelp ribbons anchored to cached rock formations
      const formations = [
        { x: 245, y: 518, h: 42 },
        { x: 375, y: 535, h: 48 },
        { x: 515, y: 525, h: 44 },
        { x: 685, y: 536, h: 52 },
        { x: 825, y: 505, h: 56 },
      ];
      ctx.strokeStyle = 'rgba(20, 184, 166, 0.38)';
      ctx.lineWidth = 3;
      for (const f of formations) {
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

    _drawStaticCoastalCliffs(ctx) {
      // --- LEFT ROCKY COVE BOUNDARY ---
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

      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.beginPath();
      ctx.moveTo(0, 255);
      ctx.lineTo(54, 268);
      ctx.lineTo(86, 305);
      ctx.lineTo(24, 324);
      ctx.lineTo(0, 310);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(8, 22, 34, 0.56)';
      ctx.beginPath();
      ctx.moveTo(0, 365);
      ctx.lineTo(174, 362);
      ctx.lineTo(190, 422);
      ctx.lineTo(0, 430);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(125, 211, 252, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(14, 376);
      ctx.lineTo(70, 374);
      ctx.moveTo(128, 370);
      ctx.lineTo(172, 378);
      ctx.stroke();

      // --- RIGHT ROCKY HEADLAND BOUNDARY ---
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

      ctx.fillStyle = 'rgba(8, 22, 34, 0.5)';
      ctx.beginPath();
      ctx.moveTo(960, 372);
      ctx.lineTo(886, 376);
      ctx.lineTo(852, 434);
      ctx.lineTo(960, 442);
      ctx.closePath();
      ctx.fill();
    },

    drawCoastalBoundaries(ctx, t) {
      const sprite = typeof ctx.drawImage === 'function'
        ? this.getOrBuildSprite('coastalCliffs', LOGICAL_WIDTH, LOGICAL_HEIGHT, (o) => this._drawStaticCoastalCliffs(o))
        : null;
      if (sprite) {
        ctx.drawImage(sprite, 0, 0);
      } else {
        this._drawStaticCoastalCliffs(ctx);
      }

      // Small Rocky Tidepools carved into the left & right shelves (animated shimmer)
      this.drawTidepool(ctx, 56, 362, 30, 10, t);
      this.drawTidepool(ctx, 118, 382, 24, 8, t + 1.2);
      this.drawShorelineDetails(ctx, 28, 340, t);
      this.drawShorelineDetails(ctx, 96, 336, t + 0.8);
      this.drawTidepool(ctx, 912, 392, 26, 8, t + 2.1);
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

      // Docking hold progress gauge + glowing emerald mooring hawser line
      if (b.dockedTime > 0) {
        const pct = clamp(b.dockedTime / b.requiredDockTime, 0, 1);
        ctx.strokeStyle = `rgba(52, 211, 153, ${0.45 + 0.45 * pct})`;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(162, 326);
        ctx.quadraticCurveTo(
          (162 + (b.x - b.width * 0.46)) * 0.5,
          342 - 12 * pct,
          b.x - b.width * 0.46,
          b.y - 8
        );
        ctx.stroke();
        ctx.setLineDash([]);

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

    _drawStaticBargeHull(ctx, width, height) {
      const hw = width * 0.5;
      const hh = height * 0.5;
      const cabX = hw * 0.34;
      const cabW = 38;
      const cabH = 30;

      // Stern Pilothouse Cabin & Roof
      ctx.fillStyle = '#334155';
      ctx.fillRect(cabX, -hh - cabH, cabW, cabH);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cabX, -hh - cabH, cabW, cabH);
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(cabX - 3, -hh - cabH - 4, cabW + 6, 5);

      // Cabin porthole windows
      ctx.fillStyle = '#fde68a';
      ctx.fillRect(cabX + 6, -hh - cabH + 7, 10, 9);
      ctx.fillRect(cabX + 21, -hh - cabH + 7, 10, 9);
      ctx.strokeStyle = '#e0a94f';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cabX + 6, -hh - cabH + 7, 10, 9);
      ctx.strokeRect(cabX + 21, -hh - cabH + 7, 10, 9);

      // Exhaust funnel stack
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(cabX + cabW - 10, -hh - cabH - 12, 6, 12);
      ctx.fillStyle = '#e0a94f';
      ctx.fillRect(cabX + cabW - 11, -hh - cabH - 12, 8, 3);

      // Cargo on Deck: Crates, straps & steel drum
      ctx.fillStyle = '#8b5e3c';
      ctx.fillRect(-hw * 0.62, -hh - 20, 40, 20);
      ctx.strokeStyle = '#4a321f';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-hw * 0.62, -hh - 20, 40, 20);
      ctx.beginPath();
      ctx.moveTo(-hw * 0.62, -hh - 20);
      ctx.lineTo(-hw * 0.62 + 40, -hh);
      ctx.stroke();

      ctx.fillStyle = '#a47148';
      ctx.fillRect(-hw * 0.62 + 44, -hh - 26, 44, 26);
      ctx.strokeRect(-hw * 0.62 + 44, -hh - 26, 44, 26);
      ctx.beginPath();
      ctx.moveTo(-hw * 0.62 + 44, -hh);
      ctx.lineTo(-hw * 0.62 + 88, -hh - 26);
      ctx.stroke();

      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.64, -hh);
      ctx.lineTo(-hw * 0.62 + 20, -hh - 20);
      ctx.lineTo(-hw * 0.62 + 42, -hh);
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.fillRect(-hw * 0.62 + 92, -hh - 15, 11, 15);
      ctx.strokeStyle = '#94a3b8';
      ctx.strokeRect(-hw * 0.62 + 92, -hh - 15, 11, 15);

      // Deck Safety Railings
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.78, -hh - 7);
      ctx.lineTo(cabX - 4, -hh - 7);
      for (let rx = -hw * 0.78; rx <= cabX - 4; rx += 18) {
        ctx.moveTo(rx, -hh);
        ctx.lineTo(rx, -hh - 8);
      }
      ctx.stroke();

      // Heavy Steel Hull & Wooden Rub-Strake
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

      ctx.fillStyle = '#785032';
      ctx.fillRect(-hw + 2, -hh, width - 4, 6);
      ctx.fillStyle = '#c97f22';
      ctx.fillRect(-hw + 12, 2, width - 24, 6);

      ctx.fillStyle = '#cbd5e1';
      for (let rvx = -hw + 18; rvx <= hw - 18; rvx += 22) {
        ctx.beginPath();
        ctx.arc(rvx, -hh + 11, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Bow Bollard + Tow Shackle Ring & Stern Bitt
      ctx.fillStyle = '#334155';
      ctx.fillRect(-hw * 0.92 - 4, -hh - 6, 8, 6);
      ctx.fillStyle = '#e0a94f';
      ctx.beginPath();
      ctx.arc(-hw * 0.92, -10, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#e0a94f';
      ctx.fillRect(hw * 0.84, -hh - 6, 6, 6);
    },

    drawBarge(ctx) {
      const b = GameState.barge;
      const t = GameState.elapsedTime;
      const vib = GameState.chain.tension > 0.72 ? (GameState.chain.tension - 0.72) * 4.5 : 0;
      const vxOff = vib ? Math.sin(t * 68) * vib : 0;
      const vyOff = vib ? Math.cos(t * 54) * vib * 0.6 : 0;

      ctx.save();
      ctx.translate(b.x + vxOff, b.y + vyOff);
      ctx.rotate(b.angle);

      const hw = b.width * 0.5;
      const hh = b.height * 0.5;
      const cabX = hw * 0.34;
      const cabW = 38;
      const cabH = 30;

      const spriteKey = `barge_${b.width}x${b.height}`;
      const sprite = typeof ctx.drawImage === 'function'
        ? this.getOrBuildSprite(spriteKey, 240, 150, (o) => {
            o.save();
            o.translate(120, 88);
            this._drawStaticBargeHull(o, b.width, b.height);
            o.restore();
          })
        : null;
      if (sprite) {
        ctx.drawImage(sprite, -120, -88);
      } else {
        this._drawStaticBargeHull(ctx, b.width, b.height);
      }

      // Live animated stern signal lantern glow
      const lGlow = ctx.createRadialGradient(cabX + cabW * 0.5, -hh - cabH - 9, 1, cabX + cabW * 0.5, -hh - cabH - 9, 18);
      lGlow.addColorStop(0, 'rgba(254, 240, 138, 0.55)');
      lGlow.addColorStop(1, 'rgba(254, 240, 138, 0)');
      ctx.fillStyle = lGlow;
      ctx.beginPath();
      ctx.arc(cabX + cabW * 0.5, -hh - cabH - 9, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(cabX + cabW * 0.5, -hh - cabH - 9, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Hull waterline foam curls when underway
      if (Math.abs(b.vx) > 12) {
        const wakeIntensity = clamp(Math.abs(b.vx) / 70, 0.25, 1);
        ctx.strokeStyle = `rgba(224, 242, 254, ${0.55 * wakeIntensity})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-hw + 4, hh - 4);
        ctx.quadraticCurveTo(-hw - 10, hh + 2, -hw - 20 * wakeIntensity, hh + 4);
        ctx.moveTo(hw - 6, hh - 4);
        ctx.quadraticCurveTo(hw + 10, hh + 2, hw + 18 * wakeIntensity, hh + 4);
        ctx.stroke();
      }

      // Visual feedback for active bow trim repositioning
      if (GameState.input.trimUp || GameState.input.trimDown) {
        const up = GameState.input.trimUp;
        ctx.fillStyle = '#7dd3fc';
        ctx.font = '800 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(up ? '▲ BOW LIFT' : '▼ BOW DIP', -hw * 0.55, -hh - 32);
      }

      ctx.restore();
    },

    drawForgedChainSegments(ctx, links, baseColor, highlightColor, linkScale = 1, ratchetOffset = 0) {
      if (!links || links.length < 2) return;
      for (let i = 0; i < links.length - 1; i++) {
        const a = links[i];
        const b = links[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const segDist = Math.hypot(dx, dy) || 1;
        const angle = Math.atan2(dy, dx);
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;

        // Animated phase shifts alternating flat vs edge-on links during ratcheting
        const phaseIdx = Math.floor(i + ratchetOffset * 2);
        const isFlatLink = Math.abs(phaseIdx) % 2 === 0;

        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(angle);

        const len = Math.max(7, segDist * 0.62) * linkScale;
        const wid = (isFlatLink ? 3.8 : 2.1) * linkScale;

        // Outer forged link silhouette
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 2.1 * linkScale;
        ctx.beginPath();
        ctx.ellipse(0, 0, len, wid, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Specular metallic glint on upper edge
        ctx.strokeStyle = highlightColor;
        ctx.lineWidth = 0.9 * linkScale;
        ctx.beginPath();
        ctx.ellipse(0, -0.5 * linkScale, len * 0.72, wid * 0.55, 0, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();

        // Stud pin across flat link center
        if (isFlatLink) {
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = 1.4 * linkScale;
          ctx.beginPath();
          ctx.moveTo(0, -wid * 0.85);
          ctx.lineTo(0, wid * 0.85);
          ctx.stroke();
        }
        ctx.restore();
      }
    },

    drawChain(ctx) {
      const ch = GameState.chain;
      const nodes = GameState.capstans;

      // 1. Interconnecting Verlet relay chains & brass chain guides between capstan nodes
      for (const ic of ch.interChains || []) {
        const fromNode = nodes[ic.fromIdx];
        const toNode = nodes[ic.toIdx];
        if (!fromNode || !toNode) continue;

        const isHot = fromNode.visualState === 'overload' || toNode.visualState === 'overload';
        const isAct = fromNode.visualState === 'active' || toNode.visualState === 'active';
        const baseColor = isHot ? '#fb7185' : isAct ? '#7dd3fc' : '#64748b';
        const hiColor = isHot ? '#fecdd3' : '#e0f2fe';

        this.drawForgedChainSegments(ctx, ic.links, baseColor, hiColor, 0.72, ch.ratchetOffset * 0.7);

        // Brass chain guide roller pulley at target entry
        const lastPt = ic.links[ic.links.length - 1];
        if (lastPt) {
          ctx.save();
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#e0a94f';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(lastPt.x, lastPt.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // 2. Main Verlet anchor chain from lead capstan (Node A) to barge bow
      const links = ch.links;
      if (!links.length || ch.snapped) return;

      const strainColor =
        ch.tension > 0.78
          ? '#fb7185'
          : ch.tension > 0.45
            ? '#fbbf24'
            : '#94a3b8';
      const hiColor =
        ch.tension > 0.78
          ? '#fecdd3'
          : ch.tension > 0.45
            ? '#fef08a'
            : '#e2e8f0';

      this.drawForgedChainSegments(ctx, links, strainColor, hiColor, 1.0, ch.ratchetOffset);

      // Visual snag indicator when chain rubs against reef, buoy, or closed gate
      if (ch.snagCount > 0) {
        const mid = links[Math.floor(links.length * 0.5)];
        if (mid) {
          ctx.save();
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(mid.x, mid.y, 8, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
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

      // Wave crest specular lighting glints
      ctx.fillStyle = 'rgba(254, 249, 195, 0.42)';
      for (let gx = 200; gx <= 840; gx += 64) {
        const shimmer = 0.5 + 0.5 * Math.sin(t * 3.4 + gx * 0.04);
        if (shimmer > 0.62) {
          const gy = WaterSystem.getSurfaceY(gx) - 1;
          ctx.fillRect(gx - 5 * shimmer, gy, 10 * shimmer, 1.8);
        }
      }

      // Subtle Animated Current Streamlines & Directional Chevrons
      for (let i = 0; i < w.flowParticles.length; i++) {
        const fp = w.flowParticles[i];
        const vec = WaterSystem.getCurrentVector(fp.x, t);
        const speedNorm = clamp(Math.abs(vec.x) / 48, 0.2, 1);
        const dir = vec.dir;
        const streakLen = fp.len * (0.65 + speedNorm * 0.7);
        const isStrongSeaward = vec.x > 26;
        const isShorewardEddy = vec.x < -4;

        ctx.save();
        ctx.globalAlpha = fp.alpha * (0.45 + speedNorm * 0.55);
        ctx.strokeStyle = isStrongSeaward
          ? '#fde68a'
          : isShorewardEddy
            ? '#6ee7b7'
            : '#bae6fd';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(fp.x - dir * streakLen * 0.5, fp.y);
        ctx.lineTo(fp.x + dir * streakLen * 0.5, fp.y);
        // Subtle directional chevron tip on every 3rd streamline
        if (i % 3 === 0) {
          const tipX = fp.x + dir * streakLen * 0.5;
          ctx.moveTo(tipX - dir * 4.5, fp.y - 3);
          ctx.lineTo(tipX, fp.y);
          ctx.lineTo(tipX - dir * 4.5, fp.y + 3);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Moon-Tide Eddies: Pre-activation warning indicators & Archimedean spiral water animations
      if (w.eddies && w.eddies.length && w.eddiesActive) {
        const cols = GameState.collisions || {};
        const anyHit = cols.inEddy || cols.chainInEddy;
        for (const ed of w.eddies) {
          if (!ed.active || ed.state === 'dormant') continue;
          const rotDir = ed.direction ?? ed.dir ?? 1;
          const inten = ed.intensity ?? 1;
          const dRad = ed.dangerRadius || ed.radius;

          if (ed.state === 'warning') {
            // Pre-activation warning indicator: pulsing hazard perimeter & countdown
            const pulse = 0.5 + 0.5 * Math.sin(t * 9);
            ctx.save();
            ctx.translate(ed.x, ed.y);
            ctx.scale(1, 0.42);
            ctx.strokeStyle = `rgba(251, 191, 36, ${0.45 + 0.45 * pulse})`;
            ctx.lineWidth = 2.4;
            ctx.setLineDash([7, 5]);
            ctx.beginPath();
            ctx.arc(0, 0, dRad, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = `rgba(251, 113, 133, ${0.14 * pulse})`;
            ctx.beginPath();
            ctx.arc(0, 0, dRad * 0.72, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();

            ctx.save();
            ctx.fillStyle = '#fde68a';
            ctx.font = '800 9px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(`⚠ EDDY ${ed.timeRemaining.toFixed(1)}s`, ed.x, ed.y - 20);
            ctx.restore();
            continue;
          }

          // Active vortex: spiral water arms + danger radius perimeter
          ctx.save();
          ctx.translate(ed.x, ed.y);
          ctx.scale(1, 0.44);

          // Faint danger-radius perimeter highlight
          ctx.strokeStyle = anyHit
            ? 'rgba(251, 113, 133, 0.72)'
            : ed.moving
              ? 'rgba(196, 181, 253, 0.42)'
              : 'rgba(125, 211, 252, 0.34)';
          ctx.lineWidth = anyHit ? 2.1 : 1.3;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          ctx.arc(0, 0, dRad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);

          // Multi-arm Archimedean spiral water animation
          ctx.rotate(t * (2.2 + inten * 1.4) * rotDir);
          ctx.strokeStyle = anyHit
            ? 'rgba(251, 113, 133, 0.9)'
            : ed.moving
              ? 'rgba(216, 180, 254, 0.78)'
              : 'rgba(186, 230, 253, 0.62)';
          ctx.lineWidth = anyHit ? 2.4 : 1.85;
          for (let arm = 0; arm < 2; arm++) {
            const baseA = arm * Math.PI;
            ctx.beginPath();
            const steps = 16;
            for (let s = 0; s <= steps; s++) {
              const frac = s / steps;
              const theta = baseA + frac * Math.PI * 2.4 * rotDir;
              const sr = 5 + (dRad - 7) * frac;
              const px = Math.cos(theta) * sr;
              const py = Math.sin(theta) * sr;
              if (s === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.stroke();
          }
          ctx.restore();

          if (ed.moving) {
            const patLabel =
              ed.movementPattern === 'pendulum_surge'
                ? 'SURGE ↔'
                : ed.movementPattern === 'spiral_drift'
                  ? 'SPIRAL ↻'
                  : 'SWEEP →';
            ctx.save();
            ctx.fillStyle = anyHit ? '#fda4af' : 'rgba(221, 214, 254, 0.85)';
            ctx.font = '800 8px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(patLabel, ed.x, ed.y - 18);
            ctx.restore();
          }
        }
      }

      // Expanding Water Surface Ripples
      for (const rp of w.ripples) {
        const a = (1 - rp.life / rp.maxLife) * 0.65;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rp.rx, rp.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    },

    drawCapstan(ctx) {
      const nodes = GameState.capstans.length ? GameState.capstans : [GameState.capstan];
      const t = GameState.elapsedTime;
      const recIdx = GameState.advanced ? GameState.advanced.recommendedNodeIndex : -1;
      for (let i = 0; i < nodes.length; i++) {
        this.drawCapstanNode(
          ctx,
          nodes[i],
          i === GameState.selectedCapstanIndex,
          i === GameState.input.hoverCapstanIndex,
          t,
          i === recIdx
        );
      }
    },

    drawCapstanNode(ctx, cap, isSelected, isHovered, t, isRecommended = false) {
      const r = cap.radius;
      const vState = cap.visualState || (isSelected ? 'selected' : 'inactive');
      const isOverload = vState === 'overload';
      const isSpinning = Math.abs(cap.angularVelocity) > 0.22;
      const capVib = isOverload
        ? 1.6
        : isSelected && GameState.chain.tension > 0.72
          ? (GameState.chain.tension - 0.72) * 3.2
          : 0;
      const vibX = capVib ? Math.sin(t * 78 + cap.x) * capVib : 0;
      const vibY = capVib ? Math.cos(t * 64 + cap.y) * capVib * 0.7 : 0;

      ctx.save();
      ctx.translate(cap.x + vibX, cap.y + vibY);

      // Recommended cool standby node beacon for load distribution (Advanced stages)
      if (isRecommended && !isSelected) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 7);
        ctx.save();
        ctx.strokeStyle = `rgba(52, 211, 153, ${0.55 + 0.45 * pulse})`;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 16, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#6ee7b7';
        ctx.font = '800 8px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('COOL • TAB', 0, -r - 27);
        ctx.restore();
      }

      // Hover ring for mouse/pointer discoverability
      if (isHovered && !isSelected) {
        ctx.save();
        ctx.strokeStyle = 'rgba(224, 169, 79, 0.75)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r + 15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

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

        // Active hauling / slacking rotational direction cue around selected capstan
        if (GameState.input.haul && !cap.brakeEngaged) {
          ctx.fillStyle = '#7dd3fc';
          ctx.font = '800 11px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('↺ HAUL', 0, r + 26);
        } else if (GameState.input.slack && !cap.brakeEngaged) {
          ctx.fillStyle = '#fde68a';
          ctx.font = '800 11px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('↻ SLACK', 0, r + 26);
        }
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

      // 6 Wooden Handspikes (Mechanical Handles + motion trail when briskly spinning)
      if (Math.abs(cap.angularVelocity) > 0.75) {
        const dirSign = cap.angularVelocity < 0 ? 1 : -1;
        ctx.strokeStyle = 'rgba(224, 169, 79, 0.26)';
        ctx.lineWidth = 3;
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI * 2 * i) / 6;
          ctx.beginPath();
          ctx.arc(0, 0, r * 1.38, a, a + dirSign * 0.28, dirSign < 0);
          ctx.stroke();
        }
      }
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

      // Outer Drum Rim & 12-Tooth Ratchet Gear Ring
      const rimColor = isOverload
        ? '#fb7185'
        : isSelected
          ? '#38bdf8'
          : isSpinning
            ? '#34d399'
            : '#64748b';

      // Ratchet Gear Teeth
      const teeth = cap.teethCount || 12;
      ctx.fillStyle = isOverload ? '#fda4af' : '#94a3b8';
      for (let i = 0; i < teeth; i++) {
        const a = (Math.PI * 2 * i) / teeth;
        ctx.save();
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(r - 2, -2.5);
        ctx.lineTo(r + 4.5, -1.2);
        ctx.lineTo(r + 3.2, 2.8);
        ctx.lineTo(r - 2, 2.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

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

      // Wrapped Chain Coils Wound Around the Rotating Drum Barrel
      const coils = clamp(Math.round(cap.wrappedCoils || 2), 1, 5);
      const wrapColor = isOverload ? '#fb7185' : GameState.chain.tension > 0.6 ? '#fbbf24' : '#94a3b8';
      for (let c = 0; c < coils; c++) {
        const coilR = r * (0.48 + c * 0.085);
        ctx.strokeStyle = wrapColor;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 2.5]);
        ctx.beginPath();
        ctx.arc(0, 0, coilR, 0.15 * c, Math.PI * 2 - 0.2);
        ctx.stroke();
      }
      ctx.setLineDash([]);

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

      // Spring-Loaded Mechanical Ratchet Pawl Arm & Lock Pin
      ctx.save();
      ctx.translate(r * 0.86, -r * 0.84);
      const pawlTilt = cap.pawlLifted
        ? -0.58
        : cap.brakeEngaged
          ? 0.08
          : -(cap.pawlBounce || 0) * 0.34;
      ctx.rotate(pawlTilt);

      // Pawl lever arm engaging gear tooth
      ctx.fillStyle = cap.brakeEngaged ? '#fb7185' : cap.pawlLifted ? '#94a3b8' : '#e0a94f';
      ctx.beginPath();
      ctx.moveTo(0, -3);
      ctx.lineTo(-15, 4);
      ctx.lineTo(-12, 8);
      ctx.lineTo(2, 3);
      ctx.closePath();
      ctx.fill();

      // Pawl pivot pin
      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Tension-limit indicator near node when hit
      if (cap.tensionLimitHit) {
        ctx.fillStyle = '#fb7185';
        ctx.font = '800 9px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('MAX TENSION', 0, r + 37);
      }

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

      // Ratchet friction sparks
      for (const sp of GameState.ratchetSparks) {
        const a = 1 - sp.life / sp.maxLife;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 2.2 * a + 0.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Bow wake foam droplets, funnel smoke plumes & docking celebration sparks
      const fx = GameState.fx;
      if (fx) {
        ctx.fillStyle = 'rgba(224, 242, 254, 0.85)';
        for (const p of fx.foamParticles) {
          ctx.save();
          ctx.globalAlpha = 1 - p.life / p.maxLife;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
        for (const p of fx.smokeParticles) {
          ctx.save();
          ctx.globalAlpha = (1 - p.life / p.maxLife) * 0.45;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        for (const p of fx.dockParticles) {
          const a = 1 - p.life / p.maxLife;
          ctx.save();
          ctx.globalAlpha = a;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * (0.6 + 0.4 * a), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    },

    _drawStaticVignetteOverlay(ctx) {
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

    drawAtmosphericOverlay(ctx, t = 0) {
      // Drifting cove sea-mist ribbons near horizon & pier
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const mx = ((t * (12 + i * 5) + i * 280) % (LOGICAL_WIDTH + 220)) - 110;
        const my = 328 + i * 24;
        ctx.fillStyle = 'rgba(186, 230, 253, 0.055)';
        ctx.beginPath();
        ctx.ellipse(mx, my, 125, 16, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      const sprite = typeof ctx.drawImage === 'function'
        ? this.getOrBuildSprite('vignetteOverlay', LOGICAL_WIDTH, LOGICAL_HEIGHT, (o) => this._drawStaticVignetteOverlay(o))
        : null;
      if (sprite) {
        ctx.drawImage(sprite, 0, 0);
      } else {
        this._drawStaticVignetteOverlay(ctx);
      }
    },

    drawCanvasHUD(ctx) {
      const pr = GameState.pressure;
      const ch = GameState.chain;
      const b = GameState.barge;
      const lvl = LevelSystem.getCurrentLevel();

      // Top-left level banner with dynamic shifting current vector indicator
      ctx.save();
      ctx.fillStyle = 'rgba(7, 16, 27, 0.78)';
      ctx.fillRect(16, 14, 336, 54);
      ctx.strokeStyle = 'rgba(224, 169, 79, 0.36)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(16, 14, 336, 54);

      const objPct = GameState.objectives ? Math.round(GameState.objectives.haulProgress * 100) : 0;
      ctx.fillStyle = '#e0a94f';
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.fillText(`⚓ SHIFT ${lvl.id} [${(lvl.tier || 'Shift').toUpperCase()}] • ${lvl.name.toUpperCase()}`, 26, 30);

      const cVec = WaterSystem.getCurrentVector(b.x, GameState.elapsedTime);
      const knots = Math.abs(cVec.x).toFixed(0);
      const dirArrow = cVec.x > 5 ? '→ SEAWARD' : cVec.x < -5 ? '← SHOREWARD' : '≈ SLACK';
      ctx.fillStyle = cVec.x > 26 ? '#fde68a' : cVec.x < -5 ? '#6ee7b7' : '#bae6fd';
      ctx.font = '700 10.5px system-ui, sans-serif';
      ctx.fillText(`🌊 ${knots}kt ${dirArrow}  •  Hull ${b.hullIntegrity}%  •  Barge ${objPct}%`, 26, 47);

      // Subtle animated current intensity bar inside banner
      const barPct = clamp(Math.abs(cVec.x) / 56, 0, 1);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(26, 54, 140, 5);
      ctx.fillStyle = cVec.x > 26 ? '#fbbf24' : cVec.x < -5 ? '#34d399' : '#38bdf8';
      ctx.fillRect(26, 54, 140 * barPct, 5);

      if (!GameState.water.eddiesActive) {
        ctx.fillStyle = '#6ee7b7';
        ctx.font = '800 8.5px system-ui, sans-serif';
        ctx.fillText('MOON-TIDE EDDIES: INACTIVE', 178, 59);
      }

      // Prominent Central Mechanical Pressure Gauge
      this.drawCentralPressureGauge(ctx, LOGICAL_WIDTH * 0.5, 68, 52);

      // Top-right Chain Tension & Node Load Panel
      const gx = LOGICAL_WIDTH - 246;
      ctx.fillStyle = 'rgba(7, 16, 27, 0.78)';
      ctx.fillRect(gx, 14, 230, 54);
      ctx.strokeStyle = 'rgba(224, 169, 79, 0.36)';
      ctx.strokeRect(gx, 14, 230, 54);

      const selCap = CapstanSystem.getSelected();
      ctx.fillStyle = '#e0a94f';
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.fillText(`◎ NODE ${selCap.id}: ${selCap.name.toUpperCase()}`, gx + 10, 30);

      // Brake status badge inside top-right panel
      ctx.textAlign = 'right';
      ctx.fillStyle = selCap.brakeEngaged ? '#fda4af' : '#6ee7b7';
      ctx.font = '800 8.5px system-ui, sans-serif';
      ctx.fillText(selCap.brakeEngaged ? '⛨ BRAKED' : '⚙ FREE', gx + 220, 30);
      ctx.textAlign = 'left';

      // Chain tension bar
      ctx.fillStyle = '#94adc8';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillText(`⛓ TENSION ${Math.round(ch.tension * 100)}%`, gx + 10, 53);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(gx + 108, 45, 110, 9);
      // Sweet tension zone markers (22%..80%) during Stage 1 tutorial
      if (GameState.tutorial.enabled) {
        ctx.fillStyle = 'rgba(52, 211, 153, 0.22)';
        ctx.fillRect(gx + 108 + 110 * 0.22, 44, 110 * 0.58, 11);
      }
      ctx.fillStyle = ch.tension > 0.78 ? '#fb7185' : '#34d399';
      ctx.fillRect(gx + 108, 45, 110 * ch.tension, 9);

      // Top-right Active Hazards & Level Objective Card
      this.drawActiveHazardsAndObjectiveHUD(ctx, gx);

      // Introductory Step-by-Step Tutorial Panel (Shift 1 only)
      this.drawTutorialCard(ctx, GameState.elapsedTime);

      // Advanced 4-Node Load Balance & Moving Eddy HUD (Shifts 4-5)
      this.drawAdvancedLoadHUD(ctx, GameState.elapsedTime);

      ctx.restore();
    },

    drawActiveHazardsAndObjectiveHUD(ctx, gx) {
      const obj = GameState.objectives || {};
      const cols = GameState.collisions || {};
      const w = GameState.water;
      const lvl = LevelSystem.getCurrentLevel();

      // Gather active hazards concisely
      const hazards = [];
      if (cols.inEddy || cols.chainInEddy) hazards.push('🌀 EDDY HIT');
      else if (cols.eddyWarningActive) hazards.push('⚠ EDDY SOON');
      else if (w.eddiesActive && w.eddies && w.eddies.some((e) => e.active && e.state === 'active')) {
        hazards.push(w.movingEddies ? '🌀 MOVING EDDIES' : '🌀 EDDIES');
      }
      if (GameState.obstacles.some((o) => o.type === 'gate')) hazards.push('🚧 GATE');
      if (GameState.obstacles.some((o) => o.type === 'reef')) hazards.push('🪨 REEF');
      if (GameState.obstacles.some((o) => o.type === 'buoy')) hazards.push('⭕ BUOY');
      if (GameState.chain.snagCount > 0) hazards.push('⛓ SNAG');

      const hazardSummary = hazards.length ? hazards.slice(0, 3).join(' • ') : '✓ CALM COVE';
      const pct = Math.round((obj.haulProgress || 0) * 100);
      const y = 74;

      ctx.save();
      ctx.fillStyle = 'rgba(7, 16, 27, 0.78)';
      ctx.fillRect(gx, y, 230, 56);
      ctx.strokeStyle = cols.inEddy || cols.chainInEddy ? 'rgba(251, 113, 133, 0.55)' : 'rgba(148, 184, 218, 0.24)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(gx, y, 230, 56);

      // Barge Progress / Objective row
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '800 9px system-ui, sans-serif';
      const goalLabel = cols.inDockingZone
        ? `⛵ MOORING HOLD ${Math.round((obj.berthProgress || 0) * 100)}%`
        : `⛵ OBJECTIVE: BERTH (${pct}%)`;
      ctx.fillText(goalLabel, gx + 10, y + 14);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(gx + 10, y + 19, 210, 5);
      ctx.fillStyle = cols.inDockingZone ? '#34d399' : '#38bdf8';
      ctx.fillRect(gx + 10, y + 19, 210 * clamp(obj.haulProgress || 0, 0, 1), 5);

      // Short level objective / hazard line
      ctx.fillStyle = hazards.length
        ? (cols.inEddy || cols.chainInEddy ? '#fda4af' : '#fde68a')
        : '#6ee7b7';
      ctx.font = '800 9px system-ui, sans-serif';
      ctx.fillText(`HAZARDS: ${hazardSummary}`, gx + 10, y + 36);

      ctx.fillStyle = '#94adc8';
      ctx.font = '600 8.5px system-ui, sans-serif';
      const shortObj = (lvl.objectiveLabel || lvl.name).slice(0, 42);
      ctx.fillText(shortObj, gx + 10, y + 49);
      ctx.restore();
    },

    drawAdvancedLoadHUD(ctx, t) {
      const adv = GameState.advanced;
      if (!adv || !adv.isAdvanced || GameState.capstans.length < 4) return;

      const x = 16;
      const y = 74;
      const w = 336;
      const h = 48;

      ctx.save();
      ctx.fillStyle = 'rgba(7, 16, 27, 0.78)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = adv.recommendedNodeIndex !== -1
        ? `rgba(251, 113, 133, ${0.45 + 0.4 * Math.sin(t * 6)})`
        : 'rgba(148, 184, 218, 0.24)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(x, y, w, h);

      ctx.fillStyle = '#e0a94f';
      ctx.font = '800 9px system-ui, sans-serif';
      ctx.textAlign = 'left';
      const alertText = adv.recommendedNodeIndex !== -1
        ? `⚡ OVERHEAT RISK • SWITCH NODE (${adv.recommendedNodeIndex + 1}) [TAB]`
        : GameState.collisions.inEddy || GameState.collisions.chainInEddy
          ? '🌀 EDDY CAPTURE (+DRAG / +PRESSURE) — REPOSITION!'
          : GameState.collisions.eddyWarningActive
            ? '⚠ MOON-TIDE EDDY FORMING — PREPARE TO REPOSITION!'
            : adv.currentSurgeActive
              ? '⚠ TIDE SURGE — BRAKE OR REPOSITION!'
              : '4-NODE RELAY LOAD BALANCE';
      ctx.fillStyle =
        adv.recommendedNodeIndex !== -1 || GameState.collisions.inEddy || GameState.collisions.chainInEddy
          ? '#fda4af'
          : GameState.collisions.eddyWarningActive
            ? '#fde68a'
            : '#e0a94f';
      ctx.fillText(alertText, x + 10, y + 14);

      // 4 mini load gauges for capstans A..D
      let bx = x + 10;
      const barW = 72;
      for (let i = 0; i < GameState.capstans.length; i++) {
        const cap = GameState.capstans[i];
        const isSel = i === GameState.selectedCapstanIndex;
        const pct = clamp(cap.pressure / 100, 0, 1);

        ctx.fillStyle = isSel ? '#38bdf8' : '#94adc8';
        ctx.font = '800 9px system-ui, sans-serif';
        ctx.fillText(`${cap.id}${isSel ? '*' : ''}`, bx, y + 32);

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(bx + 14, y + 25, barW - 18, 7);
        ctx.fillStyle = pct >= 0.75 ? '#fb7185' : pct >= 0.5 ? '#fbbf24' : '#34d399';
        ctx.fillRect(bx + 14, y + 25, (barW - 18) * pct, 7);

        bx += barW + 8;
      }
      ctx.restore();
    },

    drawTutorialCard(ctx, t) {
      const tut = GameState.tutorial;
      if (!tut.enabled || GameState.levelIndex !== 0) return;

      const step = TutorialSystem.getCurrentStep();
      const pulse = 0.5 + 0.5 * Math.sin(t * 4.5);
      const x = 16;
      const y = 74;
      const w = 368;
      const h = 68;

      ctx.save();
      ctx.fillStyle = 'rgba(7, 16, 27, 0.84)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = `rgba(224, 169, 79, ${0.42 + 0.35 * pulse})`;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(x, y, w, h);

      // Step pills 1..5
      let px = x + 12;
      for (let i = 0; i < TutorialSystem.steps.length; i++) {
        const done = tut.completedSteps[i];
        const curr = i === tut.stepIndex;
        ctx.fillStyle = done ? '#34d399' : curr ? '#e0a94f' : '#1e293b';
        ctx.fillRect(px, y + 8, 22, 13);
        ctx.fillStyle = done || curr ? '#07101b' : '#94adc8';
        ctx.font = '800 9px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(done ? `${i + 1}✓` : String(i + 1), px + 11, y + 18);
        px += 26;
      }

      // Simple completion objective tag on right side of tutorial header
      const distMeters = Math.max(0, Math.round((GameState.barge.x - GameState.barge.berthMaxX) * 0.25));
      const objText = GameState.collisions.inDockingZone
        ? 'HOLD IN BERTH TO MOOR!'
        : `OBJECTIVE: MOOR (${distMeters}m)`;
      ctx.textAlign = 'right';
      ctx.fillStyle = GameState.collisions.inDockingZone ? '#6ee7b7' : '#7dd3fc';
      ctx.font = '800 9px system-ui, sans-serif';
      ctx.fillText(objText, x + w - 10, y + 18);

      // Current tutorial step title & guidance
      ctx.textAlign = 'left';
      ctx.fillStyle = '#fde68a';
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.fillText(step.title, x + 12, y + 36);

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.fillText(step.instruction, x + 12, y + 53);
      ctx.restore();
    },

    drawTutorialWorldIndicators(ctx, t) {
      const tut = GameState.tutorial;
      if (!tut.enabled || GameState.levelIndex !== 0) return;

      const step = TutorialSystem.getCurrentStep();
      const bob = Math.sin(t * 5) * 5;
      const selCap = CapstanSystem.getSelected();
      const nodeB = GameState.capstans[1] || selCap;
      const b = GameState.barge;

      ctx.save();
      if (step.id === 'select') {
        // Point to Node B (Terrace Winch)
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(nodeB.x, nodeB.y, nodeB.radius + 17 + bob * 0.35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        this.drawPointerCallout(ctx, nodeB.x + 12, nodeB.y - nodeB.radius - 34 + bob, 'CLICK NODE B / [TAB]');
      } else if (step.id === 'wrap') {
        // Highlight drum coils around selected capstan
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(selCap.x, selCap.y, selCap.radius + 16 + bob * 0.3, 0, Math.PI * 2);
        ctx.stroke();

        this.drawPointerCallout(ctx, selCap.x + 32, selCap.y - selCap.radius - 32 + bob, 'WRAP COILS: HOLD [D] / HAUL');
      } else if (step.id === 'ratchet') {
        // Curved arrow cue around selected capstan handle
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(selCap.x, selCap.y, selCap.radius + 20, -Math.PI * 0.85, -Math.PI * 0.15);
        ctx.stroke();

        this.drawPointerCallout(ctx, selCap.x + 36, selCap.y - selCap.radius - 34 + bob, 'RATCHET: [SPACE] / HAUL');
      } else if (step.id === 'tension') {
        // Callout under the top-right chain tension gauge
        const gx = LOGICAL_WIDTH - 135;
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(gx, 96 + bob * 0.5);
        ctx.lineTo(gx, 72);
        ctx.stroke();
        this.drawPointerCallout(ctx, gx - 20, 108 + bob * 0.5, 'KEEP TENSION 22%–80%');
      } else if (step.id === 'haul') {
        // Animated shoreward tow chevrons from barge toward berth
        const berthMid = (b.berthMinX + b.berthMaxX) * 0.5;
        if (!GameState.collisions.inDockingZone) {
          for (let i = 0; i < 3; i++) {
            const ax = lerp(b.x - b.width * 0.55, berthMid + 30, ((t * 0.65 + i * 0.33) % 1));
            const ay = 342;
            ctx.strokeStyle = 'rgba(110, 231, 183, 0.85)';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(ax + 7, ay - 6);
            ctx.lineTo(ax, ay);
            ctx.lineTo(ax + 7, ay + 6);
            ctx.stroke();
          }
          this.drawPointerCallout(ctx, berthMid, 256 + bob * 0.5, 'HAUL BARGE HERE TO MOOR');
        }
      }
      ctx.restore();
    },

    drawPointerCallout(ctx, cx, cy, label) {
      ctx.save();
      ctx.font = '800 10px system-ui, sans-serif';
      const padX = 8;
      const w = ctx.measureText(label).width + padX * 2;
      const x = clamp(cx - w * 0.5, 12, LOGICAL_WIDTH - w - 12);
      const y = clamp(cy - 11, 76, 560);
      ctx.fillStyle = 'rgba(7, 16, 27, 0.9)';
      ctx.fillRect(x, y, w, 20);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(x, y, w, 20);
      ctx.fillStyle = '#fef08a';
      ctx.textAlign = 'center';
      ctx.fillText(label, x + w * 0.5, y + 13.5);
      ctx.restore();
    },

    drawCentralPressureGauge(ctx, cx, cy, r) {
      const pr = GameState.pressure;
      const val = clamp(pr.value, 0, 100);
      const needleVal = clamp(pr.needleValue, 0, 100);
      const isCrit = val >= pr.warnMax;
      const isWarn = val >= pr.safeMax && !isCrit;
      const pulse = isCrit ? 0.5 + 0.5 * Math.sin(pr.warningPulse) : isWarn ? 0.4 + 0.35 * Math.sin(pr.warningPulse) : 0;

      const startA = Math.PI * 0.75; // 135 deg
      const sweep = Math.PI * 1.5;   // 270 deg
      const valToAngle = (v) => startA + (clamp(v, 0, 100) / 100) * sweep;

      ctx.save();
      ctx.translate(cx, cy);

      // Pulsing critical warning halo behind dial
      if (isCrit || isWarn) {
        ctx.fillStyle = isCrit
          ? `rgba(251, 113, 133, ${0.32 * pulse})`
          : `rgba(251, 191, 36, ${0.2 * pulse})`;
        ctx.beginPath();
        ctx.arc(0, 0, r + 13, 0, Math.PI * 2);
        ctx.fill();
      }

      // Mechanical brass mounting bracket & gauge feed pipe
      ctx.fillStyle = '#334155';
      ctx.fillRect(-10, r - 4, 20, 14);
      ctx.fillStyle = '#e0a94f';
      ctx.fillRect(-14, r + 6, 28, 5);

      // Outer brushed-brass bezel
      const bezelGrad = ctx.createLinearGradient(-r, -r, r, r);
      bezelGrad.addColorStop(0, '#f3d08a');
      bezelGrad.addColorStop(0.5, '#b87b28');
      bezelGrad.addColorStop(1, '#784c14');
      ctx.fillStyle = bezelGrad;
      ctx.beginPath();
      ctx.arc(0, 0, r + 6, 0, Math.PI * 2);
      ctx.fill();

      // Bezel rivets
      ctx.fillStyle = '#fef3c7';
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI * 2 * i) / 6;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (r + 3), Math.sin(a) * (r + 3), 1.4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Dial face
      ctx.fillStyle = '#091322';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isCrit ? '#fb7185' : '#1e3a5f';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 1. Safe Operating Range Arc (0% - 60%)
      ctx.lineWidth = 7;
      ctx.lineCap = 'butt';
      ctx.strokeStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(0, 0, r - 9, valToAngle(0), valToAngle(pr.safeMax));
      ctx.stroke();

      // 2. Warning Zone Arc (60% - 85%)
      ctx.strokeStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(0, 0, r - 9, valToAngle(pr.safeMax), valToAngle(pr.warnMax));
      ctx.stroke();

      // 3. Critical Redline Zone Arc (85% - 100%)
      ctx.strokeStyle = isCrit && pulse > 0.5 ? '#fda4af' : '#fb7185';
      ctx.beginPath();
      ctx.arc(0, 0, r - 9, valToAngle(pr.warnMax), valToAngle(100));
      ctx.stroke();

      // Calibrated dial tick marks
      for (let t = 0; t <= 100; t += 10) {
        const a = valToAngle(t);
        const major = t % 20 === 0;
        const rIn = r - (major ? 18 : 14);
        const rOut = r - 5;
        ctx.strokeStyle = t >= pr.warnMax ? '#fda4af' : '#cbd5e1';
        ctx.lineWidth = major ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * rIn, Math.sin(a) * rIn);
        ctx.lineTo(Math.cos(a) * rOut, Math.sin(a) * rOut);
        ctx.stroke();
      }

      // Dial labels
      ctx.fillStyle = '#94adc8';
      ctx.font = '800 8px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PRESSURE', 0, -r * 0.34);

      // Status LED & Zone Label
      const statusText = isCrit ? 'REDLINE!' : isWarn ? 'WARNING' : 'SAFE';
      const statusColor = isCrit ? '#fb7185' : isWarn ? '#fbbf24' : '#34d399';
      ctx.fillStyle = statusColor;
      ctx.font = '900 9px system-ui, sans-serif';
      ctx.fillText(statusText, 0, r * 0.44);

      // Numeric readout box
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '800 12px monospace';
      ctx.fillText(`${Math.round(val)}%`, 0, r * 0.72);

      // Animated Mechanical Needle (with subtle tremble when approaching critical redline)
      const jitter = isCrit ? Math.sin(GameState.elapsedTime * 55) * 0.045 : isWarn ? Math.sin(GameState.elapsedTime * 32) * 0.015 : 0;
      const needleA = valToAngle(needleVal) + jitter;
      ctx.save();
      ctx.rotate(needleA);
      ctx.fillStyle = isCrit ? '#fb7185' : '#fef08a';
      ctx.beginPath();
      ctx.moveTo(-8, -2.2);
      ctx.lineTo(r - 12, 0);
      ctx.lineTo(-8, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Center brass pivot cap
      ctx.fillStyle = '#e0a94f';
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(0, 0, 2, 0, Math.PI * 2);
      ctx.fill();

      // Glass reflection highlight
      ctx.fillStyle = 'rgba(224, 242, 254, 0.08)';
      ctx.beginPath();
      ctx.arc(-r * 0.18, -r * 0.22, r * 0.65, Math.PI * 0.9, Math.PI * 1.85);
      ctx.fill();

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
        const rp = ParticlePool.acquire('menuRipple', this.ripples, 24);
        rp.x = e.clientX - rect.left;
        rp.y = e.clientY - rect.top;
        rp.r = 6;
        rp.life = 0;
        rp.maxLife = 1.1;
        this.ripples.push(rp);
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
        if (rp.life >= rp.maxLife) ParticlePool.releaseAt('menuRipple', this.ripples, i);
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
      this.elNode = document.getElementById('ui-node');
      this.elPressure = document.getElementById('ui-pressure');
      this.elTension = document.getElementById('ui-tension');
      this.elProgress = document.getElementById('ui-progress');
      this.elCurrent = document.getElementById('ui-current');
      this.elScore = document.getElementById('ui-score');
      this.elPauseBtn = document.getElementById('btn-pause');
      this.elBrakeBtn = document.getElementById('ctrl-brake');
      this.elHaulBtn = document.getElementById('ctrl-haul');
      this.elSlackBtn = document.getElementById('ctrl-slack');
      this.elVentBtn = document.getElementById('ctrl-vent');
      this.elTrimUpBtn = document.getElementById('ctrl-trim-up');
      this.elTrimDownBtn = document.getElementById('ctrl-trim-down');
      this.elSwitchLabel = document.getElementById('ctrl-switch-label');
      this.elFeedback = document.getElementById('interaction-feedback');
      this.elSoundBtn = document.getElementById('btn-sound');
      this.elVolume = document.getElementById('ui-volume');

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
        LevelSystem.resetCampaign();
        this.renderLevelSelector();
        this.launchSelectedLevel();
      });

      this.elMenuSoundBtn.addEventListener('click', () => this.toggleMute());
      this.elMenuVolume.addEventListener('input', (e) => {
        SoundSystem.setVolume(Number(e.target.value) / 100);
        this.syncSoundUI();
      });

      // In-game button bindings
      document.getElementById('btn-menu').addEventListener('click', () => this.returnToMenu());
      this.btnOverlayMenu.addEventListener('click', () => this.returnToMenu());
      document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());
      document.getElementById('btn-restart').addEventListener('click', () => this.restartLevel());
      this.elSoundBtn.addEventListener('click', () => this.toggleMute());
      if (this.elVolume) {
        this.elVolume.addEventListener('input', (e) => {
          SoundSystem.setVolume(Number(e.target.value) / 100);
          this.syncSoundUI();
        });
      }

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
        const unlocked = LevelSystem.isUnlocked(idx);
        const cleared = Boolean(GameState.clearedLevels[lvl.id]);
        btn.className =
          'level-pill' +
          (idx === GameState.selectedLevelIndex ? ' selected' : '') +
          (!unlocked ? ' locked' : '');
        const badge = cleared ? '✓' : unlocked ? '' : '🔒';
        btn.innerHTML = `
          <span class="level-pill-num">SHIFT ${lvl.id} ${badge}</span>
          <span class="level-pill-tier">${lvl.tier} • ${lvl.capstanCount}N</span>
          <span class="level-pill-name">${lvl.name}</span>
        `;
        btn.addEventListener('click', () => {
          if (!LevelSystem.isUnlocked(idx)) {
            SoundSystem.ratchetClank();
            this.elMenuSelectedDesc.textContent = `Locked: Clear Shift ${idx} to unlock ${lvl.name}`;
            return;
          }
          GameState.selectedLevelIndex = idx;
          SoundSystem.ratchetClick(1.2);
          this.renderLevelSelector();
        });
        this.elMenuLevelList.appendChild(btn);
      });

      const sel = LevelSystem.levels[GameState.selectedLevelIndex] || LevelSystem.levels[0];
      const clearedSel = Boolean(GameState.clearedLevels[sel.id]);
      this.elMenuSelectedDesc.textContent =
        `Shift ${sel.id} (${sel.tier}): ${sel.name} • ${sel.bargeWeight}t Barge • ${sel.capstanCount} Capstans`;
      this.elMenuPlayLabel.textContent = clearedSel ? `REPLAY SHIFT ${sel.id}` : `PLAY SHIFT ${sel.id}`;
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
      SoundSystem.clearPending();
      InputSystem.resetInput();
      this.elOverlay.classList.add('hidden');
      GameState.status = 'title';
      this.renderLevelSelector();
      this.elGameWrapper.classList.add('view-hidden');
      this.elIntroMenu.classList.remove('view-hidden');
      MenuOceanSystem.setActive(true);
    },

    launchSelectedLevel() {
      SoundSystem.clearPending();
      InputSystem.resetInput();
      SoundSystem.ensureContext();
      SoundSystem.brakeToggle(false);
      if (!LevelSystem.isUnlocked(GameState.selectedLevelIndex)) {
        GameState.selectedLevelIndex = GameState.unlockedLevelIndex;
      }
      LevelSystem.loadLevel(GameState.selectedLevelIndex);
      this.elOverlay.classList.add('hidden');
      this.elIntroMenu.classList.add('view-hidden');
      this.elGameWrapper.classList.remove('view-hidden');
      MenuOceanSystem.setActive(false);
      GameState.status = 'playing';
      this.accumulator = 0;
      this.syncHUD();
    },

    startGame() {
      LevelSystem.resetCampaign();
      this.launchSelectedLevel();
    },

    restartLevel() {
      SoundSystem.clearPending();
      InputSystem.resetInput();
      LevelSystem.loadLevel(GameState.levelIndex);
      GameState.status = 'playing';
      this.accumulator = 0;
      this.elOverlay.classList.add('hidden');
      this.syncHUD();
    },

    nextLevel() {
      SoundSystem.clearPending();
      InputSystem.resetInput();
      if (GameState.levelIndex + 1 < LevelSystem.levels.length) {
        GameState.selectedLevelIndex = GameState.levelIndex + 1;
        LevelSystem.loadLevel(GameState.levelIndex + 1);
        GameState.status = 'playing';
        this.accumulator = 0;
        this.elOverlay.classList.add('hidden');
      } else {
        this.startGame();
      }
      this.syncHUD();
    },

    togglePause() {
      if (GameState.status === 'playing') {
        InputSystem.resetInput();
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
        this.syncHUD();
      } else if (GameState.status === 'paused') {
        GameState.status = 'playing';
        this.elOverlay.classList.add('hidden');
        this.syncHUD();
      }
    },

    toggleMute() {
      SoundSystem.setMuted(!GameState.sound.muted);
      this.syncSoundUI();
      if (!GameState.sound.muted) {
        SoundSystem.brakeToggle(false);
      }
    },

    syncSoundUI() {
      const icon = GameState.sound.muted ? '🔇' : '🔊';
      this.elSoundBtn.textContent = icon;
      this.elSoundBtn.classList.toggle('is-muted', GameState.sound.muted);
      this.elSoundBtn.setAttribute('aria-pressed', String(GameState.sound.muted));
      this.elMenuSoundIcon.textContent = icon;
      this.elMenuSoundText.textContent = GameState.sound.muted ? 'Sound: OFF' : 'Sound: ON';
      this.elMenuSoundBtn.classList.toggle('muted', GameState.sound.muted);
      const pct = String(Math.round(GameState.sound.volume * 100));
      this.elMenuVolume.value = pct;
      if (this.elVolume) this.elVolume.value = pct;
    },

    triggerLevelClear() {
      InputSystem.resetInput();
      const hullBonus = GameState.barge.hullIntegrity * 3;
      const timeBonus = Math.max(0, Math.round(180 - GameState.levelTime * 3));
      GameState.score += 250 + hullBonus + timeBonus;
      LevelSystem.recordCompletion(GameState.levelTime, GameState.barge.hullIntegrity);
      LevelSystem.updateObjectives();
      SoundSystem.levelClear();

      // Trigger celebratory mooring sparks
      FxSystem.spawnDockSparks(GameState.barge.x - GameState.barge.width * 0.35, GameState.barge.y - 16, 18);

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
      InputSystem.resetInput();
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

    showFeedback(msg, duration = 1.4) {
      GameState.input.feedbackText = msg;
      GameState.input.feedbackUntil = GameState.elapsedTime + duration;
      if (this.elFeedback) {
        this.elFeedback.textContent = msg;
        this.elFeedback.classList.remove('hidden');
      }
    },

    _pulseTimers: Object.create(null),

    pulseControl(id) {
      const btn = document.getElementById(id);
      if (!btn) return;
      if (this._pulseTimers[id]) clearTimeout(this._pulseTimers[id]);
      btn.classList.add('active');
      this._pulseTimers[id] = setTimeout/**
 * Halcyon Capstan — Nautical Harbor Engineering & Capstan Simulation Game
 * Architecture:
 *  1. Centralized GameState & Object Pool (ParticlePool)
 *  2. Procedural Web Audio Engine (SoundSystem)
 *  3. Progressive 5-Shift Campaign & Tutorial (LevelSystem, TutorialSystem, FxSystem)
 *  4. Tidepool Water, Shifting Currents & Moon-Tide Eddies (WaterSystem)
 *  5. Multi-Node Capstan Machinery & Verlet Anchor Chains (CapstanSystem, ChainSystem)
 *  6. Barge Buoyancy/Drag & Boiler Pressure Control (BargeSystem, PressureSystem)
 *  7. Custom 2D Collision Detection & SAT Separation (PhysicsSystem)
 *  8. Unified Keyboard, Pointer & Touch Input (InputSystem)
 *  9. Cached Offscreen Canvas Renderer & Fixed-Timestep Loop (Renderer, GameEngine)
 */
(() => {
        btn.classList.remove('active');
        delete this._pulseTimers[id];
      }, 160);
    },

    syncHUD() {
      this.elLevel.textContent = `${GameState.levelIndex + 1} / ${LevelSystem.levels.length}`;
      const pVal = Math.round(GameState.pressure.value);
      this.elPressure.textContent = `${pVal}%`;
      this.elPressure.className = 'chip-value' + (pVal >= 80 ? ' danger' : pVal >= 55 ? ' warn' : '');

      const sel = CapstanSystem.getSelected();
      if (this.elNode && sel) {
        this.elNode.textContent = sel.id;
      }
      const tVal = Math.round(GameState.chain.tension * 100);
      if (this.elTension) {
        this.elTension.textContent = `${tVal}%`;
        this.elTension.className = 'chip-value' + (tVal >= 82 ? ' danger' : tVal >= 60 ? ' warn' : '');
      }
      const progVal = GameState.objectives ? Math.round(GameState.objectives.haulProgress * 100) : 0;
      if (this.elProgress) {
        this.elProgress.textContent = GameState.collisions.inDockingZone ? 'BERTH ✓' : `${progVal}%`;
        this.elProgress.className = 'chip-value' + (GameState.collisions.inDockingZone ? ' ok' : '');
      }
      if (this.elCurrent) {
        const cVec = WaterSystem.getCurrentVector(GameState.barge.x, GameState.elapsedTime);
        const dirGlyph = cVec.x > 5 ? '→' : cVec.x < -5 ? '←' : '≈';
        this.elCurrent.textContent = `${Math.abs(cVec.x).toFixed(0)}kt ${dirGlyph}`;
        this.elCurrent.className = 'chip-value' + (cVec.x > 26 ? ' warn' : '');
      }

      if (this.elPauseBtn) {
        const paused = GameState.status === 'paused';
        this.elPauseBtn.textContent = paused ? '▶' : '❚❚';
        this.elPauseBtn.classList.toggle('is-active', paused);
        this.elPauseBtn.setAttribute('aria-pressed', String(paused));
      }

      this.elScore.textContent = String(GameState.score);
      this.elBrakeBtn.classList.toggle('engaged', Boolean(sel && sel.brakeEngaged));
      this.elBrakeBtn.setAttribute('aria-pressed', String(Boolean(sel && sel.brakeEngaged)));
      if (this.elSwitchLabel && GameState.capstans.length) {
        this.elSwitchLabel.innerHTML = `NODE ${sel.id} (${GameState.selectedCapstanIndex + 1}/${GameState.capstans.length}) <small>(Tab)</small>`;
      }

      // Visual active sync for keyboard + touch controls
      this.elHaulBtn.classList.toggle('active', GameState.input.haul);
      this.elSlackBtn.classList.toggle('active', GameState.input.slack);
      this.elVentBtn.classList.toggle('active', GameState.input.vent);
      this.elTrimUpBtn.classList.toggle('active', GameState.input.trimUp);
      this.elTrimDownBtn.classList.toggle('active', GameState.input.trimDown);

      if (this.elFeedback) {
        if (GameState.elapsedTime < GameState.input.feedbackUntil && GameState.input.feedbackText) {
          this.elFeedback.textContent = GameState.input.feedbackText;
          this.elFeedback.classList.remove('hidden');
        } else {
          this.elFeedback.classList.add('hidden');
        }
      }
    },

    FIXED_DT: 1 / 60,
    accumulator: 0,

    stepSimulation(dt) {
      GameState.levelTime += dt;
      WaterSystem.update(dt, GameState.elapsedTime);
      CapstanSystem.update(dt);
      ChainSystem.update(dt);
      BargeSystem.update(dt, GameState.elapsedTime);
      PressureSystem.update(dt);
      PhysicsSystem.update(dt, GameState.elapsedTime);
      FxSystem.update(dt);
      TutorialSystem.update(dt);
      LevelSystem.updateObjectives();

      if (GameState.status === 'playing' && LevelSystem.checkCompletion()) {
        this.triggerLevelClear();
      } else if (GameState.status === 'playing') {
        const failure = LevelSystem.checkFailure();
        if (failure) {
          GameState.failReason = failure;
          this.triggerGameOver();
        }
      }
    },

    loop(now) {
      const rawDt = Math.max(0, Math.min(0.05, (now - this.lastTime) / 1000));
      this.lastTime = now;
      GameState.elapsedTime += rawDt;
      SoundSystem.updateAmbience(rawDt);

      if (GameState.status === 'title') {
        MenuOceanSystem.update(rawDt);
        MenuOceanSystem.render(GameState.elapsedTime);
      } else if (GameState.status === 'playing') {
        this.accumulator = Math.min(this.accumulator + rawDt, this.FIXED_DT * 4);
        while (this.accumulator + 1e-7 >= this.FIXED_DT && GameState.status === 'playing') {
          this.stepSimulation(this.FIXED_DT);
          this.accumulator = Math.max(0, this.accumulator - this.FIXED_DT);
        }
        this.syncHUD();
        Renderer.render(this.ctx);
      } else {
        // Keep ambient harbor waves gently moving behind pause/end overlays at capped fixed steps
        const ambientDt = Math.min(rawDt, 0.033);
        WaterSystem.update(ambientDt, GameState.elapsedTime);
        ChainSystem.update(ambientDt);
        FxSystem.update(ambientDt);
        Renderer.render(this.ctx);
      }

      requestAnimationFrame((t) => this.loop(t));
    },
  };

  // Expose modular systems cleanly on window for debugging & automated verification
  const api = {
    GameState,
    ParticlePool,
    SoundSystem,
    LevelSystem,
    TutorialSystem,
    FxSystem,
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
  window.HalcyonCapstan = api;
  window.HalyconCapston = api;

  window.addEventListener('DOMContentLoaded', () => {
    GameEngine.init();
  });
})();
