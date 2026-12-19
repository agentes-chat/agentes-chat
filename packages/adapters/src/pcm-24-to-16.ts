/*
 * Adapted from hermes-whatsapp-voice, sidecar/src/audio.rs (Downsampler).
 * MIT License
 *
 * Copyright (c) 2026 Ashwanth Balakrishnan
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const HALF = 16;
const CUTOFF = 7400 / 24000;

// Output n sits at input position 1.5n. Normalize each Hann-windowed phase for unity DC gain.
function phase(fraction: number) {
  const taps = Float64Array.from({ length: 2 * HALF }, (_, k) => {
    const x = Math.PI * (k + 1 - HALF - fraction);
    const sinc = x === 0 ? 2 * CUTOFF : Math.sin(2 * CUTOFF * x) / x;
    return sinc * (0.5 + 0.5 * Math.cos(x / HALF));
  });
  const sum = taps.reduce((a, b) => a + b);
  return taps.map((weight) => weight / sum);
}

const even = phase(0);
const odd = phase(0.5);

export function create24To16() {
  let tail = new Uint8Array(0);
  let offset = 0; // absolute input sample at the start of tail
  let emitted = 0;
  return (pcm: Uint8Array, final = false) => {
    const bytes = new Uint8Array(tail.length + pcm.length);
    bytes.set(tail);
    bytes.set(pcm, tail.length);
    const input = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    const count = offset + input.length;
    // Wait for the right half of the window, except at EOF where we zero-pad to the original duration.
    const end = final ? Math.floor(count / 1.5) : Math.max(0, Math.ceil((count - HALF) / 1.5));
    const out = new Int16Array(end - emitted);
    for (let i = 0; i < out.length; i++, emitted++) {
      const start = Math.floor(emitted * 1.5) - offset + 1 - HALF;
      const taps = emitted % 2 ? odd : even;
      let sum = 0;
      for (let k = 0; k < taps.length; k++) sum += (input[start + k] ?? 0) * (taps[k] ?? 0);
      out[i] = Math.max(-32768, Math.min(32767, Math.round(sum)));
    }
    // Keep only the next window's history and any trailing half-sample.
    const keepFrom = Math.max(0, Math.floor(emitted * 1.5) + 1 - HALF);
    tail = bytes.slice((keepFrom - offset) * 2);
    offset = keepFrom;
    return new Uint8Array(out.buffer);
  };
}
