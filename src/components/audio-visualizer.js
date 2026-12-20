/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

class AudioVisualizer extends HTMLElement {
  constructor() {
    super();
    this.active = false;
    this.points = new Float32Array(20);
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.resizeObserver = new ResizeObserver(([entry]) => this.resize(entry.contentRect));
    this.animate = this.animate.bind(this);
    this.refresh = this.refresh.bind(this);
  }

  connectedCallback() {
    this.style.display = 'block';
    this.style.width = '100%';
    this.style.height = '100%';
    this.innerHTML = `
      <canvas aria-hidden="true"
        style="width:100%;height:100%;display:block;color:var(--color-accent-secondary)"></canvas>
    `;
    this.canvas = this.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.motion.addEventListener('change', this.refresh);
    this.color = getComputedStyle(this.canvas).color;
    this.themeObserver = new MutationObserver(() => {
      this.color = getComputedStyle(this.canvas).color;
      this.draw();
    });
    this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    this.resizeObserver.observe(this);
    this.resize(this.getBoundingClientRect());
  }

  disconnectedCallback() {
    this.themeObserver.disconnect();
    this.resizeObserver.disconnect();
    this.motion.removeEventListener('change', this.refresh);
    this.disconnect();
  }

  resize({ width, height }) {
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * this.pixelRatio);
    this.canvas.height = Math.round(height * this.pixelRatio);
    this.refresh();
  }

  connect(audioContext, sourceNode) {
    this.disconnect();
    try {
      this.analyser = audioContext.createAnalyser();
      this.analyser.fftSize = 512;
      this.dataArray = new Uint8Array(this.analyser.fftSize);
      this.source = sourceNode;
      this.source.connect(this.analyser);
      this.setActive(true);
    } catch (error) {
      this.disconnect();
      console.warn('Could not display audio waveform:', error.name);
    }
  }

  disconnect() {
    this.setActive(false);
    if (this.source && this.analyser) {
      try {
        // Leave all other destinations of the source (including playback) intact.
        this.source.disconnect(this.analyser);
      } catch {
        // The source may already have been disconnected by the audio session.
      }
    }
    this.source = null;
    this.analyser = null;
    this.dataArray = null;
  }

  setActive(isActive) {
    const active = Boolean(isActive && this.analyser);
    if (this.active === active) return;
    this.active = active;
    this.refresh();
  }

  refresh() {
    cancelAnimationFrame(this.animationId);
    this.animationId = null;
    this.points.fill(0);
    if (!this.isConnected || !this.ctx || !this.canvas.width || !this.canvas.height) return;
    this.draw();
    if (this.active && !this.motion.matches) {
      this.animationId = requestAnimationFrame(this.animate);
    }
  }

  animate(time) {
    this.animationId = requestAnimationFrame(this.animate);
    if (time - this.lastFrame < 1000 / 30) return;
    this.lastFrame = time;
    this.analyser.getByteTimeDomainData(this.dataArray);
    const end = this.points.length - 1;
    // Taper the waveform at both edges and keep loud sounds inside the meter.
    for (let i = 1; i < end; i++) {
      const fraction = i / end;
      const sample = this.dataArray[Math.floor(fraction * this.dataArray.length)];
      const amplitude = Math.max(-1, Math.min(1, (sample - 128) / 13));
      const target = Math.sin(fraction * Math.PI) * amplitude;
      this.points[i] += (target - this.points[i]) * 0.45;
    }
    this.draw();
  }

  draw() {
    const { width, height } = this.canvas;
    const { ctx, points } = this;
    const step = width / (points.length - 1);
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 2 * this.pixelRatio;
    ctx.globalAlpha = this.active && !this.motion.matches ? 1 : 0.35;
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    let previous = height / 2;
    for (let i = 1; i < points.length; i++) {
      const y = height * (0.5 + points[i] * 0.45);
      ctx.quadraticCurveTo((i - 1) * step, previous, (i - 0.5) * step, (previous + y) / 2);
      previous = y;
    }
    ctx.lineTo(width, height / 2);
    ctx.stroke();
  }
}

customElements.define('audio-visualizer', AudioVisualizer);
