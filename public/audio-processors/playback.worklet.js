/**
 * Copyright 2025 Google LLC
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

/**
 * Audio Playback Worklet Processor for playing PCM audio
 */

class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.audioQueue = [];
    this.readOffset = 0;

    this.port.onmessage = (event) => {
      if (event.data === "interrupt") {
        // Clear the queue on interrupt
        this.audioQueue.length = 0;
        this.readOffset = 0;
      } else if (event.data instanceof Float32Array && event.data.length > 0) {
        // Add audio data to the queue
        this.audioQueue.push(event.data);
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (output.length === 0) return true;

    const channel = output[0];
    let outputIndex = 0;

    // Fill the output buffer from the queue
    while (outputIndex < channel.length && this.audioQueue.length > 0) {
      const currentBuffer = this.audioQueue[0];

      const remainingOutput = channel.length - outputIndex;
      const remainingBuffer = currentBuffer.length - this.readOffset;
      const copyLength = Math.min(remainingOutput, remainingBuffer);

      // Advance a cursor, avoiding a copy of the remaining audio every render.
      for (let i = 0; i < copyLength; i++) {
        channel[outputIndex++] = currentBuffer[this.readOffset++];
      }

      if (this.readOffset === currentBuffer.length) {
        this.audioQueue.shift();
        this.readOffset = 0;
      }
    }

    // Fill remaining output with silence
    channel.fill(0, outputIndex);

    return true;
  }
}

registerProcessor("pcm-processor", PCMProcessor);
