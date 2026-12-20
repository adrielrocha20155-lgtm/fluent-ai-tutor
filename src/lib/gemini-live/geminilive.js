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

/**
 * Gemini Live API Utilities
 * Based on multimodalLiveApi.ts - converted to JavaScript
 */

const CONNECTION_TIMEOUT_MS = 20_000;

export const MultimodalLiveResponseType = {
  TEXT: "TEXT",
  AUDIO: "AUDIO",
  SETUP_COMPLETE: "SETUP COMPLETE",
  INTERRUPTED: "INTERRUPTED",
  TURN_COMPLETE: "TURN COMPLETE",
  TOOL_CALL: "TOOL_CALL",
  ERROR: "ERROR",
  INPUT_TRANSCRIPTION: "INPUT_TRANSCRIPTION",
  OUTPUT_TRANSCRIPTION: "OUTPUT_TRANSCRIPTION",
};

/**
 * Parses response messages from the Gemini Live API
 */
export class MultimodalLiveResponseMessage {
  constructor(data) {
    this.data = "";
    this.type = "";
    const content = data?.serverContent;
    this.endOfTurn = Boolean(content?.turnComplete);

    const firstPart = content?.modelTurn?.parts?.[0];
    if (data instanceof ArrayBuffer) {
      this.type = MultimodalLiveResponseType.AUDIO;
      this.data = data;
    } else if (data?.type === "error" || data?.error) {
      this.type = MultimodalLiveResponseType.ERROR;
    } else if (data?.setupComplete === true) {
      this.type = MultimodalLiveResponseType.SETUP_COMPLETE;
    } else if (content?.interrupted) {
      this.type = MultimodalLiveResponseType.INTERRUPTED;
    } else if (content?.turnComplete) {
      this.type = MultimodalLiveResponseType.TURN_COMPLETE;
    } else if (content?.inputTranscription || content?.outputTranscription) {
      const chunk = content.inputTranscription || content.outputTranscription;
      this.type = content.inputTranscription
        ? MultimodalLiveResponseType.INPUT_TRANSCRIPTION
        : MultimodalLiveResponseType.OUTPUT_TRANSCRIPTION;
      this.data = {
        text: typeof chunk.text === "string" ? chunk.text : "",
        finished: Boolean(chunk.finished),
      };
    } else if (Array.isArray(data?.toolCall?.functionCalls)) {
      this.type = MultimodalLiveResponseType.TOOL_CALL;
      this.data = {
        functionCalls: data.toolCall.functionCalls.filter(call => typeof call?.name === "string"),
      };
    } else if (firstPart?.text) {
      this.type = MultimodalLiveResponseType.TEXT;
      this.data = firstPart.text;
    } else if (firstPart?.inlineData) {
      this.type = MultimodalLiveResponseType.AUDIO;
      this.data = firstPart.inlineData.data;
    }
  }
}

/**
 * Function call definition for tool use
 */
export class FunctionCallDefinition {
  constructor(name, description, parameters, requiredParameters) {
    this.name = name;
    this.description = description;
    this.parameters = parameters;
    this.requiredParameters = requiredParameters;
  }

  functionToCall() {}

  getDefinition() {
    return {
      name: this.name,
      description: this.description,
      parameters: { required: this.requiredParameters, ...this.parameters },
    };
  }

  runFunction(parameters) {
    return this.functionToCall(parameters);
  }
}

/**
 * Main Gemini Live API client
 */
export class GeminiLiveAPI {
  constructor() {
    this.responseModalities = ["AUDIO"];
    this.systemInstructions = "";
    this.googleGrounding = false;
    this.enableAffectiveDialog = true; // Default affective dialog
    this.voiceName = "Puck"; // Default voice
    this.temperature = 1.0; // Default temperature
    this.proactivity = { proactiveAudio: true }; // Proactivity config
    this.inputAudioTranscription = false;
    this.outputAudioTranscription = false;
    this.enableFunctionCalls = false;
    this.functionsMap = new Map();
    this.previousImage = null;
    this.totalBytesSent = 0;

    // Automatic activity detection settings with defaults
    this.automaticActivityDetection = {
      disabled: false,
      silence_duration_ms: 2000,
      prefix_padding_ms: 500,
      end_of_speech_sensitivity: "END_SENSITIVITY_UNSPECIFIED",
      start_of_speech_sensitivity: "START_SENSITIVITY_UNSPECIFIED",
    };

    this.connected = false;
    this.webSocket = null;
    this.lastSetupMessage = null; // Store the last setup message

    this._pending = null;
    this.onReceiveResponse = () => {};
    this.onConnectionStarted = () => {};
    this.onOpen = () => {};
    this.onClose = () => {};
    this.onError = () => {};
  }

  setSystemInstructions(newSystemInstructions) {
    this.systemInstructions = newSystemInstructions;
  }

  setGoogleGrounding(newGoogleGrounding) {
    this.googleGrounding = newGoogleGrounding;
  }

  setResponseModalities(modalities) {
    this.responseModalities = modalities;
  }

  setVoice(voiceName) {
    this.voiceName = voiceName;
  }

  setProactivity(proactivity) {
    this.proactivity = proactivity;
  }

  setInputAudioTranscription(enabled) {
    this.inputAudioTranscription = enabled;
  }

  setOutputAudioTranscription(enabled) {
    this.outputAudioTranscription = enabled;
  }

  setEnableFunctionCalls(enabled) {
    this.enableFunctionCalls = enabled;
  }

  addFunction(newFunction) {
    this.functionsMap.set(newFunction.name, newFunction);
  }

  callFunction(functionName, parameters) {
    const tool = this.functionsMap.get(functionName);
    if (!tool || !parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
      return false;
    }
    return tool.runFunction(parameters);
  }

  async connect(token, sessionId = null) {
    this.disconnect();
    const controller = new AbortController();
    this._pending = controller;
    const { signal } = controller;
    const timer = setTimeout(() => {
      controller.abort(new DOMException("Live setup timed out", "TimeoutError"));
    }, CONNECTION_TIMEOUT_MS);

    try {
      const response = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recaptcha_token: token }),
        signal,
      });
      if (!response.ok) {
        const error = new Error("Authentication failed");
        error.status = response.status;
        throw error;
      }

      const { session_token: sessionToken } = await response.json();
      signal.throwIfAborted();
      if (typeof sessionToken !== "string" || !sessionToken) {
        throw new Error("No session token");
      }
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const sessionParam = sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : "";
      const url = `${protocol}//${window.location.host}/ws?token=${encodeURIComponent(sessionToken)}${sessionParam}`;
      await this.setupWebSocketToService(url, signal);
      signal.throwIfAborted();
    } catch (error) {
      // An earlier attempt must never close a replacement connection.
      if (this._pending === controller) this.disconnect();
      throw error;
    } finally {
      clearTimeout(timer);
      if (this._pending === controller) this._pending = null;
    }
  }

  disconnect() {
    this._pending?.abort();
    this._pending = null;
    this.connected = false;
    this.lastSetupMessage = null;
    const socket = this.webSocket;
    this.webSocket = null;
    if (socket) {
      socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
      if (socket.readyState < WebSocket.CLOSING) socket.close();
    }
  }

  setupWebSocketToService(url, signal) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.webSocket = socket;
      socket.binaryType = "arraybuffer";
      const cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });

      // Failures during setup reject connect(). After setup they notify the
      // active lesson exactly once, even when an error is followed by close.
      const fail = (error, closeEvent) => {
        if (signal.aborted || this.webSocket !== socket) return;
        if (!this.connected) {
          reject(error);
          return;
        }
        this.disconnect();
        if (closeEvent) this.onClose(closeEvent);
        else this.onError(error);
      };

      socket.onclose = event => fail(new Error("Live connection closed"), event);
      socket.onerror = () => fail(new Error("Live connection failed"));
      socket.onopen = event => {
        if (signal.aborted || this.webSocket !== socket) return;
        try {
          this.sendInitialSetupMessages();
          this.onConnectionStarted();
          this.onOpen(event);
        } catch (error) {
          fail(error);
        }
      };

      socket.onmessage = event => {
        if (signal.aborted || this.webSocket !== socket) return;
        let message;
        try {
          const data = event.data instanceof ArrayBuffer ? event.data : JSON.parse(event.data);
          message = new MultimodalLiveResponseMessage(data);
        } catch {
          fail(new Error("Invalid Live message"));
          return;
        }
        if (message.type === MultimodalLiveResponseType.ERROR) {
          fail(new Error("Live session unavailable"));
          return;
        }
        if (message.type === MultimodalLiveResponseType.SETUP_COMPLETE) {
          if (this.connected) return;
          signal.removeEventListener("abort", cancel);
          this.connected = true;
          this.totalBytesSent = 0;
          resolve();
        }
        if (this.connected && message.type) this.onReceiveResponse(message);
      };
    });
  }

  sendMessage(message) {
    if (this.webSocket?.readyState !== WebSocket.OPEN || (!this.connected && !message.setup)) {
      return false;
    }
    this.webSocket.send(JSON.stringify(message));
    return true;
  }

  getFunctionDefinitions() {
    return Array.from(this.functionsMap.values(), tool => tool.getDefinition());
  }

  sendInitialSetupMessages() {
    const tools = this.getFunctionDefinitions();

    const sessionSetupMessage = {
      setup: {
        generation_config: {
          response_modalities: this.responseModalities,
          temperature: this.temperature,
          speech_config: {
            voice_config: {
              prebuilt_voice_config: {
                voice_name: this.voiceName,
              },
            },
          },
        },
        system_instruction: { parts: [{ text: this.systemInstructions }] },
        tools: { function_declarations: tools },
        proactivity: this.proactivity,

        realtime_input_config: {
          automatic_activity_detection: this.automaticActivityDetection,
        },
      },
    };

    // Add transcription config if enabled
    if (this.inputAudioTranscription) {
      sessionSetupMessage.setup.input_audio_transcription = {};
    }
    if (this.outputAudioTranscription) {
      sessionSetupMessage.setup.output_audio_transcription = {};
    }

    if (this.googleGrounding) {
      sessionSetupMessage.setup.tools.google_search = {};
      // Currently can't have both Google Search with custom tools.
      delete sessionSetupMessage.setup.tools.function_declarations;
    }

    // Add affective dialog if enabled
    if (this.enableAffectiveDialog) {
      sessionSetupMessage.setup.generation_config.enable_affective_dialog = true;
    }

    // Store the setup message for later access
    this.lastSetupMessage = sessionSetupMessage;

    this.sendMessage(sessionSetupMessage);
  }

  sendTextMessage(text) {
    const textMessage = {
      client_content: {
        turns: [
          {
            role: "user",
            parts: [{ text: text }],
          },
        ],
        turn_complete: true,
      },
    };
    this.sendMessage(textMessage);
  }

  sendToolResponse(toolCallId, response) {
    const message = {
      tool_response: {
        id: toolCallId,
        response: response,
      },
    };
    this.sendMessage(message);
  }

  sendRealtimeInputMessage(data, mime_type) {
    const message = {
      realtime_input: {
        media_chunks: [
          {
            mime_type: mime_type,
            data: data,
          },
        ],
      },
    };
    if (this.sendMessage(message)) this.addToBytesSent(data);
  }

  addToBytesSent(data) {
    const encoder = new TextEncoder();
    const encodedData = encoder.encode(data);
    this.totalBytesSent += encodedData.length;
  }

  getBytesSent() {
    return this.totalBytesSent;
  }

  sendAudioMessage(pcmData) {
    // Send binary audio data directly
    if (this.connected && this.webSocket?.readyState === WebSocket.OPEN) {
      this.webSocket.send(pcmData);
      this.totalBytesSent += pcmData.byteLength;
    }
  }

  async sendImageMessage(base64Image, mime_type = "image/jpeg") {
    this.sendRealtimeInputMessage(base64Image, mime_type);
  }
}
