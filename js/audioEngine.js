/* =====================================================================
   MedScribe Live — Dual Audio Capture, Chunking & Live Transcription Engine
   Supports:
   - Microphone (getUserMedia)
   - Windows System Audio (getDisplayMedia — screen/tab + "Share system audio")
   - Simultaneous Mic + System with independent VU meters, chunk recording,
     and independent labeled transcription streams!
   - Engines:
     1. 'browser'  -> Built-in Chrome/Edge SpeechRecognition (free, mic only,
                      auto-restart loop for long consultations; system audio
                      is still recorded into IndexedDB chunks safely!)
     2. 'deepgram' -> Direct Deepgram WebSocket (nova-3-medical / nova-3)
                      with 16kHz PCM linear16 streaming, keyterm prompting,
                      KeepAlive, auto-reconnect, and dual live Mic + System!
   ===================================================================== */
(function (global) {
  'use strict';

  const db = global.MedScribeDB;
  const textUtils = global.MedScribeText;

  const ENGLISH_LANGUAGES = new Set(['en', 'en-IN', 'en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IE', 'en-NZ']);

  function pickRecorderMime() {
    if (!global.MediaRecorder) return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4'
    ];
    for (const mime of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(mime)) return mime;
      } catch (_e) { /* ignore */ }
    }
    return '';
  }

  function downsampleTo16kPCM(inputFloat32, inputSampleRate) {
    const targetRate = 16000;
    if (inputSampleRate === targetRate) {
      const pcm = new Int16Array(inputFloat32.length);
      for (let i = 0; i < inputFloat32.length; i++) {
        const s = Math.max(-1, Math.min(1, inputFloat32[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return pcm.buffer;
    }
    const ratio = inputSampleRate / targetRate;
    const outLen = Math.round(inputFloat32.length / ratio);
    const pcm = new Int16Array(outLen);
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < outLen) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < inputFloat32.length; i++) {
        accum += inputFloat32[i];
        count++;
      }
      const sample = count ? accum / count : 0;
      const clamped = Math.max(-1, Math.min(1, sample));
      pcm[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return pcm.buffer;
  }

  function sanitizeDeepgramKey(raw) {
    let clean = String(raw || '').trim();
    clean = clean.replace(/^['"]+|['"]+$/g, '').trim();
    clean = clean.replace(/^(token|bearer)\s+/i, '').trim();
    return clean;
  }

  function buildDeepgramWsUrl(opts) {
    const params = new URLSearchParams();
    const lang = opts.language || 'en-IN';
    let model = opts.dgModel || 'nova-3-medical';
    // nova-3-medical supports English locales and 'multi'; fall back to nova-3 for other languages (e.g. hi)
    if (!ENGLISH_LANGUAGES.has(lang) && lang !== 'multi') {
      model = 'nova-3';
    }
    params.set('model', model);
    params.set('language', lang);
    params.set('encoding', 'linear16');
    params.set('sample_rate', '16000');
    params.set('channels', '1');
    params.set('interim_results', 'true');
    params.set('endpointing', '350');
    params.set('utterance_end_ms', '1200');
    if (opts.autoPunctuate !== false) {
      params.set('punctuate', 'true');
      params.set('smart_format', 'true');
    } else {
      params.set('punctuate', 'false');
    }
    // Nova-3 keyterm prompting (no :boost weights; keep safely under token cap)
    if (opts.medicalTerms !== false && Array.isArray(opts.vocabulary)) {
      let approxTokens = 0;
      for (const term of opts.vocabulary) {
        const clean = String(term || '').trim();
        if (!clean) continue;
        const est = clean.split(/\s+/).length + 1;
        if (approxTokens + est > 400) break;
        params.append('keyterm', clean);
        approxTokens += est;
      }
    }
    return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
  }

  class AudioEngine {
    constructor(callbacks) {
      this.cb = callbacks || {};
      this.active = false;
      this.paused = false;
      this.targetSessionId = null;
      this.options = {};
      this.runToken = 0;

      // Active pipelines keyed by 'mic' | 'system'
      this.pipelines = {};
      this.sharedAudioCtx = null;
      this.lastMicLevelAt = 0;
      this.noSpeechCount = 0;
      // Web Speech API state
      this.recognition = null;
      this.speechRestartTimer = null;
      this.speechConsecutiveErrors = 0;
      this.chunkSeq = { mic: 0, system: 0 };
      this.elapsedGetter = () => 0;
    }

    setElapsedGetter(fn) {
      this.elapsedGetter = fn;
    }

    emit(name, ...args) {
      if (typeof this.cb[name] === 'function') {
        this.cb[name](...args);
      }
    }

    async detectSystemAudioApps() {
      if (global.location && global.location.protocol === 'file:') return null;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1200);
      try {
        const res = await fetch('/api/audio/sessions', { cache: 'no-store', signal: ctrl.signal });
        if (!res.ok) return null;
        return await res.json();
      } catch (_e) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    async listMicrophones() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return devices.filter((d) => d.kind === 'audioinput');
      } catch (_err) {
        return [];
      }
    }

    async testDeepgramKey(apiKey) {
      const clean = sanitizeDeepgramKey(apiKey);
      if (!clean) throw new Error('Please paste a Deepgram API key first.');

      // Test the actual Live WebSocket endpoint so scoped Member/Listen keys work too
      // (GET /v1/projects returns 403 for scoped keys even when streaming works).
      return new Promise((resolve, reject) => {
        let settled = false;
        let ws;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { if (ws) ws.close(); } catch (_e) { /* ignore */ }
          reject(new Error('Connection to Deepgram timed out. Check your internet connection or firewall.'));
        }, 8000);

        try {
          ws = new WebSocket(
            'wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1',
            ['token', clean]
          );
        } catch (err) {
          clearTimeout(timer);
          reject(new Error(`Could not open Deepgram WebSocket: ${(err && err.message) || err}`));
          return;
        }

        ws.onopen = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { ws.send(JSON.stringify({ type: 'CloseStream' })); } catch (_e) { /* ignore */ }
          try { ws.close(1000); } catch (_e) { /* ignore */ }
          resolve(true);
        };

        ws.onerror = () => {
          // Wait briefly for onclose to provide a more specific close code if available
        };

        ws.onclose = (ev) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (ev.code === 1008 || ev.code === 4001) {
            reject(new Error('Invalid or unauthorized Deepgram API key. Please check and copy the full key.'));
          } else {
            reject(new Error(`Deepgram rejected the connection (code ${ev.code || 'unknown'}). Check your API key and credits.`));
          }
        };
      });
    }

    async start(sessionId, opts) {
      // Create and resume AudioContext synchronously inside the user gesture BEFORE any await
      // so user activation cannot expire and leave AudioContext suspended.
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      let prewarmedCtx = null;
      if (AudioCtx) {
        try {
          prewarmedCtx = new AudioCtx();
          if (prewarmedCtx.state === 'suspended') {
            prewarmedCtx.resume().catch(() => {});
          }
        } catch (_e) {
          prewarmedCtx = null;
        }
      }

      await this.stop();

      this.sharedAudioCtx = prewarmedCtx;
      const myToken = ++this.runToken;
      this.targetSessionId = sessionId;
      this.options = { ...(opts || {}) };
      this.paused = false;
      this.active = true;
      this.speechConsecutiveErrors = 0;

      const sourceMode = this.options.sourceMode || 'mic';
      const wantMic = sourceMode === 'mic' || sourceMode === 'both';
      const wantSys = sourceMode === 'system' || sourceMode === 'both';

      if (!navigator.mediaDevices) {
        this.active = false;
        if (this.sharedAudioCtx) {
          try { await this.sharedAudioCtx.close(); } catch (_e) { /* ignore */ }
          this.sharedAudioCtx = null;
        }
        throw new Error('This browser does not support audio capture. Please use Google Chrome or Microsoft Edge.');
      }

      const useDeepgram = this.options.engine === 'deepgram' && Boolean(sanitizeDeepgramKey(this.options.deepgramApiKey));

      // Capture System Audio FIRST if requested (must run close to user gesture if falling back to browser picker)
      let sysStream = null;
      let useBridgeForSys = false;
      let detectedAppLabel = null;
      const sysMode = this.options.systemCaptureMode || 'auto';

      if (wantSys) {
        if (sysMode !== 'picker') {
          const bridgeInfo = await this.detectSystemAudioApps();
          if (bridgeInfo && bridgeInfo.ok && bridgeInfo.wasapiAvailable) {
            useBridgeForSys = true;
            detectedAppLabel = bridgeInfo.recommended || null;
          }
        }

        if (!useBridgeForSys) {
          if (typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
            this.active = false;
            throw new Error('System audio capture requires launching via Start-MedScribe.bat (recommended) or using Google Chrome / Microsoft Edge.');
          }
          try {
            sysStream = await navigator.mediaDevices.getDisplayMedia({
              video: { frameRate: { max: 1 } },
              audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
              }
            });
          } catch (err) {
            this.active = false;
            if (err && err.name === 'NotAllowedError') {
              throw new Error('System audio sharing was cancelled. Click Start again when ready.');
            }
            throw new Error(`Could not capture system audio: ${(err && err.message) || err}`);
          }

          const audioTracks = sysStream.getAudioTracks();
          if (!audioTracks.length) {
            sysStream.getTracks().forEach((t) => t.stop());
            this.active = false;
            throw new Error('No system audio detected! Either launch via Start-MedScribe.bat for automatic capture, or pick "Entire Screen" and check "Also share system audio".');
          }

          // Handle user clicking browser's floating "Stop sharing" button
          const stopHandler = () => {
            if (this.runToken === myToken && this.active) {
              this.emit('onWarning', 'System audio sharing stopped by browser.');
              this._teardownPipeline('system');
              if (!this.pipelines.mic) {
                this.emit('onExternalStop');
              }
            }
          };
          sysStream.getVideoTracks().forEach((t) => t.addEventListener('ended', stopHandler));
          audioTracks.forEach((t) => t.addEventListener('ended', stopHandler));
        }
      }

      // Capture Microphone if requested
      let micStream = null;
      if (wantMic) {
        const audioConstraint = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        };
        if (this.options.micDeviceId) {
          audioConstraint.deviceId = { exact: this.options.micDeviceId };
        }
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint, video: false });
        } catch (err) {
          if (sysStream) sysStream.getTracks().forEach((t) => t.stop());
          this.active = false;
          if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
            throw new Error('Microphone permission denied. Click the lock/tune icon in your browser address bar and allow Microphone.');
          }
          throw new Error(`Could not access microphone: ${(err && err.message) || err}`);
        }
      }

      // Check we weren't cancelled mid-prompt
      if (this.runToken !== myToken || !this.active) {
        if (micStream) micStream.getTracks().forEach((t) => t.stop());
        if (sysStream) sysStream.getTracks().forEach((t) => t.stop());
        return { usedEngine: 'cancelled' };
      }

      // Count existing chunk seq so resumed sessions append cleanly (after media prompts so user gesture isn't delayed)
      try {
        const existing = await db.getChunksMetaForSession(sessionId);
        this.chunkSeq.mic = existing.filter((c) => c.source === 'mic').length;
        this.chunkSeq.system = existing.filter((c) => c.source === 'system').length;
      } catch (_e) {
        this.chunkSeq = { mic: 0, system: 0 };
      }

      // Start pipelines for each captured stream
      if (this.sharedAudioCtx && this.sharedAudioCtx.state === 'suspended') {
        try { await this.sharedAudioCtx.resume(); } catch (_e) { /* ignore */ }
      }
      if (micStream) {
        this._setupPipeline('mic', micStream, myToken, useDeepgram, sessionId);
      }
      if (useBridgeForSys) {
        this._setupBridgeSystemPipeline(myToken, useDeepgram, sessionId);
      } else if (sysStream) {
        this._setupPipeline('system', sysStream, myToken, useDeepgram, sessionId);
      }

      // Start Built-in Browser Speech Recognition for Microphone when not using Deepgram
      let usedEngine = useDeepgram ? 'deepgram' : 'browser';
      if (!useDeepgram && wantMic) {
        const started = this._startBrowserSpeech(myToken, sessionId);
        if (!started) {
          this.emit('onWarning', 'Built-in Speech Recognition is unavailable in this browser. Audio chunks are still being recorded safely. Try Chrome/Edge or enable Deepgram in Settings.');
        }
      }
      if (!useDeepgram && wantSys) {
        this.emit('onWarning', 'System Audio is being recorded in safe chunks. To transcribe System Audio live simultaneously, add a Deepgram API key in Settings.');
      }

      return {
        usedEngine,
        micActive: Boolean(micStream),
        sysActive: Boolean(useBridgeForSys || sysStream),
        sysAutoBridge: useBridgeForSys,
        detectedApp: detectedAppLabel
      };
    }

    _setupBridgeSystemPipeline(myToken, useDeepgram, sessionId) {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      const audioCtx = this.sharedAudioCtx || new AudioCtx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const mediaStreamDest = audioCtx.createMediaStreamDestination();
      const abortController = new AbortController();

      const pipeline = {
        source: 'system',
        rawStream: mediaStreamDest.stream,
        audioOnlyStream: mediaStreamDest.stream,
        audioCtx,
        sourceNode: null,
        silentGain: null,
        processor: null,
        recorder: null,
        ws: null,
        keepAliveTimer: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
        meterRaf: null,
        abortController,
        closing: false
      };
      this.pipelines.system = pipeline;

      const shouldRecordChunks = this.options.recordAudioChunks !== false || !useDeepgram;
      if (shouldRecordChunks && global.MediaRecorder) {
        const mime = pickRecorderMime();
        try {
          const recorder = mime
            ? new MediaRecorder(mediaStreamDest.stream, { mimeType: mime, audioBitsPerSecond: 32000 })
            : new MediaRecorder(mediaStreamDest.stream);

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              const seq = this.chunkSeq.system++;
              const chunkRecord = {
                id: `${sessionId}_system_${seq}_${Date.now()}`,
                sessionId,
                source: 'system',
                seq,
                mimeType: ev.data.type || mime || 'audio/webm',
                size: ev.data.size,
                blob: ev.data,
                createdAt: Date.now(),
                elapsedSec: this.elapsedGetter(),
                transcribed: Boolean(useDeepgram)
              };
              db.saveChunk(chunkRecord).then((ok) => {
                if (ok) this.emit('onChunkSaved', sessionId, chunkRecord);
              });
            }
          };

          const sliceMs = Number(this.options.chunkDurationMs) || 30000;
          recorder.start(sliceMs);
          pipeline.recorder = recorder;
        } catch (_err) {
          // Graceful continue without chunk recorder
        }
      }

      if (useDeepgram) {
        this._connectDeepgramStream(pipeline, myToken, sessionId);
      }

      // Pump 16kHz mono Int16 PCM from local WASAPI bridge
      (async () => {
        let carryByte = null;
        let nextPlayTime = audioCtx.currentTime;
        try {
          const res = await fetch('/api/audio/stream', {
            cache: 'no-store',
            signal: abortController.signal
          });
          if (!res.ok || !res.body) {
            throw new Error(`Audio bridge HTTP ${res.status}`);
          }
          const reader = res.body.getReader();
          while (!pipeline.closing && this.runToken === myToken) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || !value.length) continue;

            // Align to 2-byte Int16 sample boundary
            let bytes = value;
            if (carryByte !== null) {
              const combined = new Uint8Array(1 + value.length);
              combined[0] = carryByte;
              combined.set(value, 1);
              bytes = combined;
              carryByte = null;
            }
            if (bytes.length % 2 === 1) {
              carryByte = bytes[bytes.length - 1];
              bytes = bytes.subarray(0, bytes.length - 1);
            }
            if (bytes.length < 2) continue;

            // Copy into aligned buffer for Int16Array view
            const aligned = new Uint8Array(bytes.length);
            aligned.set(bytes);
            const pcm16 = new Int16Array(aligned.buffer);

            if (this.paused) {
              this.emit('onLevel', 'system', 0);
              continue;
            }

            // Compute RMS meter & Float32 for MediaRecorder destination
            const float32 = new Float32Array(pcm16.length);
            let sumSq = 0;
            for (let i = 0; i < pcm16.length; i++) {
              const f = pcm16[i] / 32768;
              float32[i] = f;
              sumSq += f * f;
            }
            const rms = Math.sqrt(sumSq / pcm16.length);
            const pct = rms < 0.002 ? 0 : Math.min(100, Math.round(Math.pow(rms * 4.5, 0.72) * 100));
            this.emit('onLevel', 'system', pct);

            // Feed Deepgram directly with 16kHz Int16 PCM
            if (useDeepgram && pipeline.ws && pipeline.ws.readyState === WebSocket.OPEN) {
              try {
                pipeline.ws.send(aligned.buffer);
              } catch (_e) { /* socket closing */ }
            }

            // Feed MediaStreamAudioDestinationNode for chunk recording
            if (pipeline.recorder) {
              try {
                const audioBuf = audioCtx.createBuffer(1, float32.length, 16000);
                audioBuf.getChannelData(0).set(float32);
                const bufSrc = audioCtx.createBufferSource();
                bufSrc.buffer = audioBuf;
                bufSrc.connect(mediaStreamDest);
                const now = audioCtx.currentTime;
                if (nextPlayTime < now || nextPlayTime > now + 0.25) {
                  nextPlayTime = now + 0.02;
                }
                bufSrc.start(nextPlayTime);
                nextPlayTime += audioBuf.duration;
              } catch (_e) { /* ignore */ }
            }
          }
        } catch (err) {
          if (!pipeline.closing && this.runToken === myToken && (!err || err.name !== 'AbortError')) {
            this.emit('onWarning', `System audio bridge disconnected: ${(err && err.message) || err}`);
          }
        }
      })();
    }

    _setupPipeline(source, rawStream, myToken, useDeepgram, sessionId) {
      // Extract audio-only stream for audio analysis/recording (keep original rawStream reference for closing video track!)
      const audioTracks = rawStream.getAudioTracks();
      audioTracks.forEach((t) => { t.enabled = true; });
      const audioOnlyStream = new MediaStream(audioTracks);
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      const audioCtx = this.sharedAudioCtx || new AudioCtx();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const sourceNode = audioCtx.createMediaStreamSource(audioOnlyStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      sourceNode.connect(analyser);

      // Muted sink gain node so ScriptProcessor executes with ZERO audio echo back to speakers!
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      silentGain.connect(audioCtx.destination);

      const pipeline = {
        source,
        rawStream,
        audioOnlyStream,
        audioCtx,
        sourceNode,
        analyser,
        silentGain,
        processor: null,
        recorder: null,
        ws: null,
        keepAliveTimer: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
        meterRaf: null,
        closing: false
      };
      this.pipelines[source] = pipeline;

      // Live level meter loop
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const tickMeter = () => {
        if (pipeline.closing || this.runToken !== myToken) return;
        if (!this.paused) {
          analyser.getByteTimeDomainData(freqData);
          let sumSq = 0;
          for (let i = 0; i < freqData.length; i++) {
            const v = (freqData[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / freqData.length);
          const pct = rms < 0.002 ? 0 : Math.min(100, Math.round(Math.pow(rms * 4.5, 0.72) * 100));
          if (source === 'mic' && pct >= 4) {
            this.lastMicLevelAt = Date.now();
          }
          this.emit('onLevel', source, pct);
        } else {
          this.emit('onLevel', source, 0);
        }
        pipeline.meterRaf = requestAnimationFrame(tickMeter);
      };
      pipeline.meterRaf = requestAnimationFrame(tickMeter);

      // Audio Chunk Recorder for long consultations (always runs if enabled, or always for non-Deepgram system audio!)
      const shouldRecordChunks = this.options.recordAudioChunks !== false || (!useDeepgram && source === 'system');
      if (shouldRecordChunks && global.MediaRecorder) {
        const mime = pickRecorderMime();
        try {
          const recorder = mime
            ? new MediaRecorder(audioOnlyStream, { mimeType: mime, audioBitsPerSecond: 32000 })
            : new MediaRecorder(audioOnlyStream);

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              const seq = this.chunkSeq[source]++;
              const chunkRecord = {
                id: `${sessionId}_${source}_${seq}_${Date.now()}`,
                sessionId,
                source,
                seq,
                mimeType: ev.data.type || mime || 'audio/webm',
                size: ev.data.size,
                blob: ev.data,
                createdAt: Date.now(),
                elapsedSec: this.elapsedGetter(),
                transcribed: Boolean(useDeepgram)
              };
              db.saveChunk(chunkRecord).then((ok) => {
                if (ok) this.emit('onChunkSaved', sessionId, chunkRecord);
              });
            }
          };

          const sliceMs = Number(this.options.chunkDurationMs) || 30000;
          recorder.start(sliceMs);
          pipeline.recorder = recorder;
        } catch (_err) {
          // Graceful continue without chunk recorder
        }
      }

      // Connect Deepgram live WebSocket streaming if active
      if (useDeepgram) {
        this._connectDeepgramStream(pipeline, myToken, sessionId);
        // ScriptProcessorNode works cleanly even on file:// origins without external worklet script fetch
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = (ev) => {
          if (pipeline.closing || this.paused || this.runToken !== myToken) return;
          if (pipeline.ws && pipeline.ws.readyState === WebSocket.OPEN) {
            const float32 = ev.inputBuffer.getChannelData(0);
            const pcmBuf = downsampleTo16kPCM(float32, audioCtx.sampleRate);
            try {
              pipeline.ws.send(pcmBuf);
            } catch (_e) { /* socket closing */ }
          }
        };
        sourceNode.connect(processor);
        processor.connect(silentGain);
        pipeline.processor = processor;
      }
    }

    _connectDeepgramStream(pipeline, myToken, sessionId) {
      if (pipeline.closing || this.runToken !== myToken) return;
      const apiKey = sanitizeDeepgramKey(this.options.deepgramApiKey);
      const wsUrl = buildDeepgramWsUrl(this.options);
      let ws;
      try {
        ws = new WebSocket(wsUrl, ['token', apiKey]);
      } catch (err) {
        this.emit('onWarning', `Deepgram connection failed (${pipeline.source}): ${err.message}`);
        return;
      }
      pipeline.ws = ws;

      ws.onopen = () => {
        if (pipeline.closing || this.runToken !== myToken) {
          ws.close();
          return;
        }
        pipeline.reconnectAttempts = 0;
        this.emit('onStreamStatus', pipeline.source, 'connected');
        // Send KeepAlive every 5 seconds so silent pauses during long consultations stay connected
        clearInterval(pipeline.keepAliveTimer);
        pipeline.keepAliveTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: 'KeepAlive' })); } catch (_e) { /* ignore */ }
          }
        }, 5000);
      };

      ws.onmessage = (event) => {
        if (pipeline.closing || this.runToken !== myToken) return;
        let data;
        try { data = JSON.parse(event.data); } catch (_e) { return; }
        if (data.type === 'Results' && data.channel && data.channel.alternatives && data.channel.alternatives[0]) {
          const transcript = (data.channel.alternatives[0].transcript || '').trim();
          if (!transcript) {
            if (data.speech_final || data.is_final) {
              this.emit('onInterim', sessionId, pipeline.source, '');
            }
            return;
          }
          if (data.is_final) {
            this.emit('onInterim', sessionId, pipeline.source, '');
            this.emit('onFinal', sessionId, pipeline.source, transcript);
          } else {
            this.emit('onInterim', sessionId, pipeline.source, transcript);
          }
        }
      };

      ws.onerror = () => {
        if (pipeline.closing || this.runToken !== myToken) return;
        this.emit('onStreamStatus', pipeline.source, 'error');
      };

      ws.onclose = (ev) => {
        clearInterval(pipeline.keepAliveTimer);
        if (pipeline.closing || this.runToken !== myToken) return;
        if (ev.code === 1006 || ev.code === 1011 || ev.code === 1001) {
          if (pipeline.reconnectAttempts < 6) {
            const delay = Math.min(8000, 800 * Math.pow(1.6, pipeline.reconnectAttempts));
            pipeline.reconnectAttempts += 1;
            this.emit('onWarning', `Reconnecting ${pipeline.source} transcription stream (attempt ${pipeline.reconnectAttempts})…`);
            pipeline.reconnectTimer = setTimeout(() => {
              this._connectDeepgramStream(pipeline, myToken, sessionId);
            }, delay);
          } else {
            this.emit('onWarning', `Lost live Deepgram connection for ${pipeline.source}. Audio chunks are still being saved locally.`);
          }
        } else if (ev.code === 1008 || ev.code === 4001) {
          this.emit('onWarning', 'Deepgram rejected the API key or stream parameters. Check Settings → Deepgram API Key.');
        } else if (ev.code !== 1000 && ev.code !== 1005) {
          this.emit('onWarning', `Deepgram ${pipeline.source} stream closed (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ''}).`);
        }
      };
    }

    updateVocabularyLive(vocabList) {
      if (!this.active || this.options.engine !== 'deepgram') return;
      this.options.vocabulary = Array.isArray(vocabList) ? vocabList : [];
      const keyterms = this.options.vocabulary.slice(0, 80);
      for (const src of Object.keys(this.pipelines)) {
        const ws = this.pipelines[src] && this.pipelines[src].ws;
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'Configure', keyterms }));
          } catch (_e) { /* ignore */ }
        }
      }
    }

    _startBrowserSpeech(myToken, sessionId) {
      const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
      if (!SR) return false;
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      const reqLang = this.options.language || 'en-IN';
      rec.lang = reqLang === 'multi' ? 'en-IN' : (reqLang === 'hi' ? 'hi-IN' : reqLang);
      this.noSpeechCount = 0;

      rec.onresult = (event) => {
        if (this.runToken !== myToken || !this.active || this.paused) return;
        this.speechConsecutiveErrors = 0;
        this.noSpeechCount = 0;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const txt = (res[0] && res[0].transcript || '').trim();
          if (res.isFinal) {
            if (txt) this.emit('onFinal', sessionId, 'mic', txt);
          } else {
            interim += (interim ? ' ' : '') + txt;
          }
        }
        this.emit('onInterim', sessionId, 'mic', interim);
      };

      rec.onerror = (event) => {
        if (this.runToken !== myToken || !this.active) return;
        if (event.error === 'aborted') {
          return; // normal during stop/pause
        }
        if (event.error === 'no-speech') {
          this.noSpeechCount += 1;
          if (this.noSpeechCount === 3 && (Date.now() - this.lastMicLevelAt) < 8000) {
            this.emit('onWarning', 'Mic audio is reaching the meter, but Browser Speech detected no speech. Check that your Windows Default Microphone matches Settings, or enable Deepgram Live.');
          }
          return;
        }
        this.speechConsecutiveErrors += 1;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.emit('onWarning', 'Browser speech recognition permission blocked. Check microphone permissions.');
          return;
        }
        if (event.error === 'audio-capture') {
          this.emit('onWarning', 'Browser speech recognition could not access your microphone (audio-capture error). Check Windows mic privacy/default device or use Deepgram Live.');
          return;
        }
        if (event.error === 'language-not-supported') {
          this.emit('onWarning', `Selected language (${rec.lang}) is not supported by Browser Speech. Try English (India) or Deepgram Live.`);
          return;
        }
        if (event.error === 'network') {
          this.emit('onWarning', 'Speech recognition network blip — reconnecting automatically…');
        }
      };

      rec.onend = () => {
        if (this.runToken !== myToken || !this.active || this.paused) return;
        clearTimeout(this.speechRestartTimer);
        const delay = this.speechConsecutiveErrors > 3 ? 1500 : 250;
        this.speechRestartTimer = setTimeout(() => {
          if (this.runToken !== myToken || !this.active || this.paused) return;
          try {
            rec.start();
          } catch (_e) {
            // Recreate if instance became stale
            this._startBrowserSpeech(myToken, sessionId);
          }
        }, delay);
      };

      try {
        rec.start();
        this.recognition = rec;
        return true;
      } catch (_err) {
        return false;
      }
    }

    pause() {
      if (!this.active || this.paused) return;
      this.paused = true;
      clearTimeout(this.speechRestartTimer);
      if (this.recognition) {
        try { this.recognition.stop(); } catch (_e) { /* ignore */ }
      }
      for (const src of Object.keys(this.pipelines)) {
        const p = this.pipelines[src];
        if (p && p.recorder && p.recorder.state === 'recording') {
          try { p.recorder.pause(); } catch (_e) { /* ignore */ }
        }
        this.emit('onLevel', src, 0);
      }
    }

    resume() {
      if (!this.active || !this.paused) return;
      this.paused = false;
      for (const src of Object.keys(this.pipelines)) {
        const p = this.pipelines[src];
        if (p && p.recorder && p.recorder.state === 'paused') {
          try { p.recorder.resume(); } catch (_e) { /* ignore */ }
        }
      }
      if (this.options.engine !== 'deepgram' && this.pipelines.mic) {
        this._startBrowserSpeech(this.runToken, this.targetSessionId);
      }
    }

    async _teardownPipeline(source) {
      const p = this.pipelines[source];
      if (!p) return;
      p.closing = true;
      delete this.pipelines[source];
      clearInterval(p.keepAliveTimer);
      clearTimeout(p.reconnectTimer);
      if (p.meterRaf) cancelAnimationFrame(p.meterRaf);
      if (p.abortController) {
        try { p.abortController.abort(); } catch (_e) { /* ignore */ }
      }

      if (p.ws) {
        const ws = p.ws;
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: 'CloseStream' }));
          } catch (_e) { /* ignore */ }
        }
        try { ws.close(); } catch (_e) { /* ignore */ }
      }

      if (p.recorder && p.recorder.state !== 'inactive') {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 600);
          p.recorder.addEventListener('stop', () => { clearTimeout(timer); resolve(); }, { once: true });
          try { p.recorder.stop(); } catch (_e) { clearTimeout(timer); resolve(); }
        });
      }

      if (p.processor) {
        try { p.processor.disconnect(); } catch (_e) { /* ignore */ }
      }
      if (p.sourceNode) {
        try { p.sourceNode.disconnect(); } catch (_e) { /* ignore */ }
      }
      if (p.silentGain) {
        try { p.silentGain.disconnect(); } catch (_e) { /* ignore */ }
      }
      if (p.audioCtx && p.audioCtx !== this.sharedAudioCtx) {
        try { await p.audioCtx.close(); } catch (_e) { /* ignore */ }
      }
      if (p.rawStream) {
        p.rawStream.getTracks().forEach((t) => {
          try { t.stop(); } catch (_e) { /* ignore */ }
        });
      }
      this.emit('onLevel', source, 0);
    }

    async stop() {
      this.runToken += 1;
      this.active = false;
      this.paused = false;
      clearTimeout(this.speechRestartTimer);
      if (this.recognition) {
        const r = this.recognition;
        this.recognition = null;
        r.onend = null;
        try { r.stop(); } catch (_e) { /* ignore */ }
      }
      const keys = Object.keys(this.pipelines);
      await Promise.all(keys.map((k) => this._teardownPipeline(k)));
      if (this.sharedAudioCtx) {
        const ctx = this.sharedAudioCtx;
        this.sharedAudioCtx = null;
        try { await ctx.close(); } catch (_e) { /* ignore */ }
      }
      this.targetSessionId = null;
    }

    /* Batch-transcribe saved audio chunks (e.g., System Audio captured in Free Mode) */
    async transcribeSavedChunks(sessionId, opts) {
      const apiKey = sanitizeDeepgramKey(opts && opts.deepgramApiKey);
      if (!apiKey) {
        throw new Error('Please enter your Deepgram API key in Settings first.');
      }
      const allChunks = await db.getChunksForSession(sessionId);
      const pendingSources = ['system', 'mic'].filter((src) =>
        allChunks.some((c) => c.source === src && !c.transcribed)
      );
      if (!pendingSources.length) {
        throw new Error('No un-transcribed audio chunks found for this patient.');
      }

      const addedSegments = [];
      for (const src of pendingSources) {
        // Combine ALL chunks for the source so WebM/Opus EBML header at chunk #0 stays intact
        const srcChunks = allChunks.filter((c) => c.source === src);
        const mimeType = srcChunks[0].mimeType || 'audio/webm';
        const combinedBlob = new Blob(srcChunks.map((c) => c.blob), { type: mimeType });

        const lang = (opts && opts.language) || 'en-IN';
        const model = (!ENGLISH_LANGUAGES.has(lang) && lang !== 'multi' && lang !== 'hi') ? 'nova-3' : ((opts && opts.dgModel) || 'nova-3-medical');
        const params = new URLSearchParams({
          model,
          language: lang,
          punctuate: 'true',
          smart_format: 'true',
          utterances: 'true'
        });

        const res = await fetch(`https://api.deepgram.com/v1/listen?${params.toString()}`, {
          method: 'POST',
          headers: {
            Authorization: `Token ${apiKey}`,
            'Content-Type': mimeType
          },
          body: combinedBlob
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => '');
          throw new Error(`Deepgram batch error (${res.status}): ${msg.slice(0, 140)}`);
        }
        const data = await res.json();
        const utterances = (data && data.results && data.results.utterances) || [];
        const baseTs = srcChunks[0].createdAt || Date.now();
        if (utterances.length) {
          for (const u of utterances) {
            const clean = (u.transcript || '').trim();
            if (!clean) continue;
            addedSegments.push({
              id: textUtils.createUUID(),
              source: src,
              text: clean,
              timestamp: baseTs + Math.round((u.start || 0) * 1000),
              elapsedSec: Math.round(u.start || 0),
              fromChunks: true
            });
          }
        } else {
          const alt = data && data.results && data.results.channels && data.results.channels[0] && data.results.channels[0].alternatives && data.results.channels[0].alternatives[0];
          const clean = (alt && alt.transcript || '').trim();
          if (clean) {
            addedSegments.push({
              id: textUtils.createUUID(),
              source: src,
              text: clean,
              timestamp: baseTs,
              elapsedSec: 0,
              fromChunks: true
            });
          }
        }

        for (const c of srcChunks) {
          await db.markChunkTranscribed(c.id);
        }
      }
      return addedSegments;
    }
  }

  global.MedScribeAudio = AudioEngine;
})(window);
