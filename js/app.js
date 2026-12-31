/* =====================================================================
   MedScribe Live — Main Application Controller
   ===================================================================== */
(function () {
  'use strict';

  const db = window.MedScribeDB;
  const textUtils = window.MedScribeText;
  const summarizer = window.MedScribeSummarizer;
  const exporters = window.MedScribeExporters;
  const AudioEngine = window.MedScribeAudio;

  const DEFAULT_SETTINGS = {
    engine: 'browser',          // 'browser' | 'deepgram'
    deepgramApiKey: '',
    dgModel: 'nova-3-medical',
    language: 'en-IN',
    sourceMode: 'mic',          // 'mic' | 'system' | 'both'
    systemCaptureMode: 'auto',  // 'auto' | 'picker'
    micDeviceId: '',
    micLabel: 'Microphone',
    sysLabel: 'System Audio',
    autosaveIntervalMs: 2000,
    chunkDurationMs: 30000,
    recordAudioChunks: true,
    autoShowSystemTip: true,
    summarizerMode: 'local',    // 'local' | 'gemini' | 'openai'
    aiApiKey: '',
    transcriptView: 'paragraph', // 'paragraph' | 'horizontal' | 'timeline'
    noteVisible: true
  };

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    vocabulary: [...textUtils.DEFAULT_VOCABULARY],
    theme: 'light',
    consentAccepted: false,
    sessions: [],
    activeSession: null,
    interim: { mic: '', system: '' },
    recording: false,
    paused: false,
    elapsedTimer: null,
    autosaveTimer: null,
    dirty: false,
    lastSavedAt: 0,
    activeChunksCount: 0,
    mainAutoScroll: true,
    audioEngine: null,
    confirmResolver: null,
    micBars: [],
    sysBars: []
  };

  const el = {};

  function cacheElements() {
    const ids = [
      'engineSubtitle', 'languageSelect', 'toggleNoteBtn', 'openVocabBtn', 'vocabBtnLabel',
      'openSessionsBtn', 'sessionsBtnLabel', 'sessionTimer', 'meterContainer',
      'micMeterGroup', 'micMeterTag', 'micMeterBars', 'micMeterPct',
      'meterDivider', 'sysMeterGroup', 'sysMeterBars', 'sysMeterPct',
      'statusPill', 'statusText', 'openSettingsBtn', 'openHelpBtn', 'themeToggleBtn', 'themeLabel', 'themeIcon',
      'consentBanner', 'consentDesc', 'consentAcceptBtn',
      'newPatientBarBtn', 'patientNameInput', 'sessionDateText', 'autosaveChip', 'autosaveText',
      'workspace', 'wordCount', 'autoPunctuateChk', 'medicalTermsChk', 'formatTextBtn', 'clearTranscriptBtn',
      'legendMicLabel', 'legendSysLabel', 'openChunksBtn', 'chunksCountLabel', 'copyTranscriptBtn',
      'engineInlineNotice', 'engineInlineNoticeText', 'engineInlineNoticeBtn',
      'transcriptViewport', 'transcriptEmptyState', 'emptySourceHint', 'transcriptContent',
      'jumpLatestBtn', 'transcriptFooterNote', 'footerChunkStatus',
      'clinicalNotePanel', 'templateSelect', 'noteTabs', 'noteSectionHelper', 'noteTextarea',
      'exportScopeSelect', 'exportTxtBtn', 'exportDocxBtn', 'exportPdfBtn', 'printNoteBtn',
      'sendToTabBtn', 'summarizeNoteBtn',
      'dockNewPatientBtn', 'dockPauseBtn', 'dockPauseIcon', 'dockPauseLabel', 'dockStartBtn', 'dockStartLabel', 'dockEndBtn',
      'sessionsBackdrop', 'sessionsDrawer', 'sessionsSummaryText', 'closeSessionsBtn',
      'sessionSearchInput', 'drawerNewPatientBtn', 'sessionsList', 'backupAllBtn', 'restoreBackupInput',
      'vocabModal', 'vocabInput', 'vocabAddBtn', 'vocabChips', 'vocabResetBtn',
      'settingsModal', 'deepgramKeyGroup', 'deepgramKeyInput', 'toggleDgKeyBtn', 'testDgKeyBtn', 'dgTestStatus',
      'dgModelSelect', 'micDeviceSelect', 'systemCaptureModeSelect', 'micLabelInput', 'sysLabelInput',
      'sysDetectChip', 'sysDetectDot', 'sysDetectText',
      'autosaveIntervalSelect', 'chunkDurationSelect', 'recordAudioChunksChk', 'autoShowSystemTipChk',
      'summarizerModeSelect', 'aiKeyGroup', 'aiApiKeyInput', 'saveSettingsBtn',
      'chunksModal', 'chunksModalSubtitle', 'chunksList', 'deleteSessionChunksBtn',
      'transcribeChunksBtn', 'downloadMicAudioBtn', 'downloadSysAudioBtn',
      'helpModal',
      'confirmModal', 'confirmModalTitle', 'confirmModalMessage', 'confirmCloseBtn', 'confirmCancelBtn', 'confirmOkBtn',
      'toastContainer'
    ];
    for (const id of ids) el[id] = document.getElementById(id);
  }

  /* ---------------------------------------------------------------------
     UI Utilities (Toast, Confirm Modal, Meters)
     --------------------------------------------------------------------- */
  function toast(message, type) {
    const div = document.createElement('div');
    div.className = 'toast' + (type ? ` toast-${type}` : '');
    div.textContent = message;
    el.toastContainer.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s';
      setTimeout(() => div.remove(), 260);
    }, 3400);
  }

  function askConfirm(title, message, okText) {
    return new Promise((resolve) => {
      el.confirmModalTitle.textContent = title || 'Please confirm';
      el.confirmModalMessage.textContent = message || '';
      el.confirmOkBtn.textContent = okText || 'Confirm';
      el.confirmModal.classList.remove('hidden');
      state.confirmResolver = resolve;
    });
  }

  function resolveConfirm(val) {
    el.confirmModal.classList.add('hidden');
    if (state.confirmResolver) {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(val);
    }
  }

  function buildMeterBars(container, count) {
    container.innerHTML = '';
    const bars = [];
    for (let i = 0; i < count; i++) {
      const bar = document.createElement('span');
      bar.className = 'meter-bar';
      const h = 4 + Math.round((i / (count - 1)) * 12);
      bar.style.height = `${h}px`;
      container.appendChild(bar);
      bars.push(bar);
    }
    return bars;
  }

  function updateMeter(source, pct) {
    const bars = source === 'system' ? state.sysBars : state.micBars;
    const pctEl = source === 'system' ? el.sysMeterPct : el.micMeterPct;
    const activeCls = source === 'system' ? 'active-sys' : 'active-mic';
    const lit = Math.round((pct / 100) * bars.length);
    for (let i = 0; i < bars.length; i++) {
      bars[i].classList.remove('active-mic', 'active-sys', 'active-high');
      if (i < lit) {
        bars[i].classList.add(i >= bars.length - 2 && pct > 75 ? 'active-high' : activeCls);
      }
    }
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  /* ---------------------------------------------------------------------
     Session Factory & Strict Separation
     --------------------------------------------------------------------- */
  function createNewSessionObject() {
    const now = Date.now();
    const tplId = 'soap';
    return {
      id: textUtils.createUUID(),
      patientName: '',
      createdAt: now,
      updatedAt: now,
      durationSec: 0,
      status: 'idle', // 'idle' | 'recording' | 'paused' | 'ended'
      templateId: tplId,
      activeTabId: summarizer.TEMPLATES[tplId].sections[0].id,
      noteSections: summarizer.emptySections(tplId),
      segments: [],
      sourceMode: state.settings.sourceMode || 'mic',
      autoPunctuate: true,
      medicalTerms: true,
      wordCount: 0
    };
  }

  function markDirty() {
    state.dirty = true;
    if (state.activeSession) {
      state.activeSession.updatedAt = Date.now();
      state.activeSession.wordCount = textUtils.countWords(state.activeSession.segments);
    }
  }

  async function saveCurrentSessionNow(silent) {
    if (!state.activeSession) return;
    if (!silent) setAutosaveUI('saving');
    state.activeSession.updatedAt = Date.now();
    state.activeSession.wordCount = textUtils.countWords(state.activeSession.segments);
    await db.saveSession(state.activeSession);
    await db.setKV('activeSessionId', state.activeSession.id);

    const idx = state.sessions.findIndex((s) => s.id === state.activeSession.id);
    const snapshot = JSON.parse(JSON.stringify(state.activeSession));
    if (idx >= 0) state.sessions[idx] = snapshot;
    else state.sessions.unshift(snapshot);
    state.sessions.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

    state.dirty = false;
    state.lastSavedAt = Date.now();
    setAutosaveUI('saved');
    updateSessionsCountBadge();
  }

  function setAutosaveUI(mode) {
    if (mode === 'saving') {
      el.autosaveChip.classList.add('saving');
      el.autosaveText.textContent = 'Saving…';
    } else {
      el.autosaveChip.classList.remove('saving');
      if (!state.lastSavedAt) {
        el.autosaveText.textContent = 'Autosave ready';
      } else {
        const secs = Math.max(0, Math.round((Date.now() - state.lastSavedAt) / 1000));
        el.autosaveText.textContent = secs < 3 ? 'Autosaved just now' : `Autosaved ${secs}s ago`;
      }
    }
  }

  function restartAutosaveLoop() {
    clearInterval(state.autosaveTimer);
    const ms = Number(state.settings.autosaveIntervalMs) || 2000;
    state.autosaveTimer = setInterval(() => {
      if (state.dirty || state.recording) {
        saveCurrentSessionNow(false).catch(() => {});
      } else {
        setAutosaveUI('saved');
      }
    }, ms);
    const secLabel = Math.round(ms / 1000);
    el.transcriptFooterNote.textContent = `Autosaved locally every ${secLabel}s · Transcript is locked (read-only) · Chunking ${state.settings.recordAudioChunks ? 'ON' : 'OFF'}`;
  }

  /* ---------------------------------------------------------------------
     New Patient & Open Session
     --------------------------------------------------------------------- */
  async function handleNewPatient() {
    if (state.recording) {
      const ok = await askConfirm(
        'Start New Patient Session?',
        'Recording is currently active. Click "Save & New Patient" to finish and save the current patient first, then open a clean blank session.',
        'Save & New Patient'
      );
      if (!ok) return;
      await endRecording();
    } else if (state.activeSession) {
      await saveCurrentSessionNow(true);
    }

    state.interim = { mic: '', system: '' };
    state.activeSession = createNewSessionObject();
    state.activeChunksCount = 0;
    state.mainAutoScroll = true;
    await saveCurrentSessionNow(false);
    renderAll();
    closeSessionsDrawer();
    el.patientNameInput.focus();
    toast('New independent patient session created.', 'success');
  }

  async function handleOpenSession(sessionId) {
    if (state.activeSession && sessionId === state.activeSession.id) {
      closeSessionsDrawer();
      return;
    }
    if (state.recording) {
      const ok = await askConfirm(
        'Switch Patient Session?',
        'Recording is active for the current patient. Switching will end and save the current recording first so transcripts never mix.',
        'Save & Open Session'
      );
      if (!ok) return;
      await endRecording();
    } else if (state.activeSession) {
      await saveCurrentSessionNow(true);
    }

    const loaded = await db.getSession(sessionId);
    if (!loaded) {
      toast('Could not find that saved session.', 'error');
      return;
    }
    // Ensure required fields exist
    if (!Array.isArray(loaded.segments)) loaded.segments = [];
    if (!loaded.noteSections || typeof loaded.noteSections !== 'object') {
      loaded.noteSections = summarizer.emptySections(loaded.templateId || 'soap');
    }
    const tpl = summarizer.TEMPLATES[loaded.templateId] || summarizer.TEMPLATES.soap;
    loaded.templateId = tpl.id;
    if (!tpl.sections.some((s) => s.id === loaded.activeTabId)) {
      loaded.activeTabId = tpl.sections[0].id;
    }

    state.interim = { mic: '', system: '' };
    state.activeSession = loaded;
    state.mainAutoScroll = true;
    await db.setKV('activeSessionId', loaded.id);
    await refreshChunkCount();
    renderAll();
    closeSessionsDrawer();
    toast(`Opened session: ${loaded.patientName || 'Unnamed Patient'}`, 'success');
  }

  async function handleDeleteSession(sessionId, name) {
    const ok = await askConfirm(
      'Delete Saved Session?',
      `Permanently delete "${name || 'Unnamed Patient'}" including its transcript, clinical note, and saved audio chunks? This cannot be undone.`,
      'Delete Session'
    );
    if (!ok) return;

    const wasActive = state.activeSession && state.activeSession.id === sessionId;
    if (wasActive && state.recording) {
      await state.audioEngine.stop();
      stopTimer();
      state.recording = false;
      state.paused = false;
    }
    await db.deleteSession(sessionId);
    state.sessions = state.sessions.filter((s) => s.id !== sessionId);

    if (wasActive) {
      state.interim = { mic: '', system: '' };
      if (state.sessions.length) {
        state.activeSession = await db.getSession(state.sessions[0].id);
      } else {
        state.activeSession = createNewSessionObject();
        await saveCurrentSessionNow(true);
      }
      await refreshChunkCount();
      renderAll();
    }
    renderSessionsDrawerList();
    updateSessionsCountBadge();
    toast('Session deleted.', 'success');
  }

  /* ---------------------------------------------------------------------
     Recording Lifecycle (Start / Pause / Resume / End)
     NOTE: Never await a modal before audioEngine.start() so browser keeps
           the user gesture required by getDisplayMedia()!
     --------------------------------------------------------------------- */
  function startTimer() {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = setInterval(() => {
      if (state.recording && !state.paused && state.activeSession) {
        state.activeSession.durationSec = (state.activeSession.durationSec || 0) + 1;
        el.sessionTimer.textContent = textUtils.formatDuration(state.activeSession.durationSec);
      }
    }, 1000);
  }

  function stopTimer() {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }

  function flushInterimsToFinal(session) {
    if (!session) return false;
    let flushed = false;
    for (const src of ['mic', 'system']) {
      const txt = (state.interim[src] || '').trim();
      if (txt) {
        appendFinalSegment(session.id, src, txt, true);
        state.interim[src] = '';
        flushed = true;
      }
    }
    return flushed;
  }

  async function startRecording() {
    if (state.recording || !state.activeSession) return;
    if (!state.consentAccepted) {
      toast('Tip: Please review and accept the consent notice banner when ready.', 'warn');
    }

    const sourceMode = state.settings.sourceMode || 'mic';
    const targetId = state.activeSession.id;
    state.activeSession.sourceMode = sourceMode;

    el.dockStartBtn.disabled = true;
    try {
      const result = await state.audioEngine.start(targetId, {
        engine: state.settings.engine,
        deepgramApiKey: state.settings.deepgramApiKey,
        dgModel: state.settings.dgModel,
        language: state.settings.language,
        sourceMode,
        systemCaptureMode: state.settings.systemCaptureMode || 'auto',
        micDeviceId: state.settings.micDeviceId,
        autoPunctuate: state.activeSession.autoPunctuate !== false,
        medicalTerms: state.activeSession.medicalTerms !== false,
        vocabulary: state.vocabulary,
        chunkDurationMs: state.settings.chunkDurationMs,
        recordAudioChunks: state.settings.recordAudioChunks
      });

      if (result.usedEngine === 'cancelled') {
        el.dockStartBtn.disabled = false;
        return;
      }

      state.recording = true;
      state.paused = false;
      state.activeSession.status = 'recording';
      startTimer();
      markDirty();
      await saveCurrentSessionNow(true);
      updateControlsUI();
      updateEngineHeaderAndNotice();

      const appSuffix = result.detectedApp ? ` (${result.detectedApp})` : '';
      if (result.usedEngine === 'deepgram') {
        const label = sourceMode === 'both' ? `Mic + System Audio${appSuffix} (Live)` : (sourceMode === 'system' ? `System Audio${appSuffix} (Live)` : 'Microphone (Live)');
        toast(`Recording started — ${label} via Deepgram ${state.settings.dgModel}.`, 'success');
      } else {
        const label = sourceMode === 'system' ? `System Audio${appSuffix} (Chunk backup)` : (sourceMode === 'both' ? `Mic (Live) + System${appSuffix} (Chunk backup)` : 'Microphone (Live)');
        toast(`Recording started — ${label}.`, 'success');
      }
    } catch (err) {
      el.dockStartBtn.disabled = false;
      toast((err && err.message) || 'Could not start recording.', 'error');
    }
  }

  function togglePause() {
    if (!state.recording || !state.activeSession) return;
    if (!state.paused) {
      state.paused = true;
      state.audioEngine.pause();
      state.activeSession.status = 'paused';
      toast('Recording paused.', 'warn');
    } else {
      state.paused = false;
      state.audioEngine.resume();
      state.activeSession.status = 'recording';
      toast('Recording resumed.', 'success');
    }
    markDirty();
    updateControlsUI();
  }

  async function endRecording() {
    if (!state.recording && !state.paused) return;
    el.dockEndBtn.disabled = true;
    await state.audioEngine.stop();
    stopTimer();
    state.recording = false;
    state.paused = false;

    if (state.activeSession) {
      // Preserve any remaining interim words so nothing spoken is lost!
      flushInterimsToFinal(state.activeSession);
      state.activeSession.status = 'ended';
      await saveCurrentSessionNow(false);
    }
    updateMeter('mic', 0);
    updateMeter('system', 0);
    updateControlsUI();
    renderTranscript();
    await refreshChunkCount();
    toast('Recording ended. Transcript and clinical note are saved.', 'success');
  }

  /* ---------------------------------------------------------------------
     Incoming Transcript Callbacks (Strictly Guarded by sessionId!)
     --------------------------------------------------------------------- */
  function appendFinalSegment(targetSessionId, source, rawText, skipRender) {
    const cleanRaw = String(rawText || '').trim();
    if (!cleanRaw) return;

    const isActive = state.activeSession && state.activeSession.id === targetSessionId;
    const refSession = isActive ? state.activeSession : null;

    const processed = textUtils.processUtterance(cleanRaw, {
      isFinal: true,
      autoPunctuate: refSession ? refSession.autoPunctuate !== false : true,
      medicalTerms: refSession ? refSession.medicalTerms !== false : true,
      vocabulary: state.vocabulary
    });
    if (!processed) return;

    const seg = {
      id: textUtils.createUUID(),
      source: source === 'system' ? 'system' : 'mic',
      text: processed,
      timestamp: Date.now(),
      elapsedSec: refSession ? (refSession.durationSec || 0) : 0
    };

    if (isActive) {
      state.activeSession.segments.push(seg);
      state.interim[source] = '';
      markDirty();
      if (!skipRender) renderTranscript();
      saveCurrentSessionNow(true).catch(() => {});
    } else {
      // If a trailing callback arrives for a PREVIOUS patient, save strictly to that patient — NEVER mix!
      db.getSession(targetSessionId).then((oldSess) => {
        if (oldSess) {
          oldSess.segments = Array.isArray(oldSess.segments) ? oldSess.segments : [];
          oldSess.segments.push(seg);
          oldSess.wordCount = textUtils.countWords(oldSess.segments);
          oldSess.updatedAt = Date.now();
          db.saveSession(oldSess);
        }
      });
    }
  }

  function handleInterim(targetSessionId, source, rawText) {
    if (!state.activeSession || targetSessionId !== state.activeSession.id) return;
    state.interim[source] = String(rawText || '').trim();
    renderTranscript();
  }

  /* ---------------------------------------------------------------------
     Rendering: Header, Controls, Horizontal Bar, Uneditable Transcript, Note
     --------------------------------------------------------------------- */
  function updateEngineHeaderAndNotice() {
    const s = state.settings;
    const isDg = s.engine === 'deepgram' && Boolean((s.deepgramApiKey || '').trim());
    el.engineSubtitle.textContent = isDg
      ? `${s.dgModel || 'nova-3-medical'} · ${s.language}`
      : `Browser Mic · ${s.language}`;

    el.consentDesc.innerHTML = isDg
      ? 'Your patient sessions are <strong>autosaved locally in this browser</strong>. Audio streams directly to <strong>Deepgram</strong> for medical transcription and is never stored on any MedScribe server. Confirm patient/speaker consent before recording.'
      : 'Your patient sessions are <strong>autosaved locally in this browser</strong>. Live mic transcription uses your browser\'s built-in Speech Engine (free, no key). Confirm patient/speaker consent before recording.';

    const srcName = s.sourceMode === 'both'
      ? `${s.micLabel} + ${s.sysLabel}`
      : (s.sourceMode === 'system' ? s.sysLabel : s.micLabel);
    el.emptySourceHint.textContent = `Source: ${srcName} · ${isDg ? `Deepgram ${s.dgModel}` : 'Built-in Speech Engine (Free)'}`;

    // Show helpful non-blocking strip if System Audio is selected without Deepgram
    if (!isDg && (s.sourceMode === 'system' || s.sourceMode === 'both')) {
      el.engineInlineNotice.classList.remove('hidden');
      el.engineInlineNoticeText.innerHTML = s.sourceMode === 'system'
        ? '<strong>Tip for live System Audio:</strong> Chrome/Edge\'s free speech engine only reads microphones. System Audio will be recorded safely in chunks (never lost!). For <em>instant live</em> System Audio text, add a Deepgram API key in Settings.'
        : '<strong>Mic + System in Free Mode:</strong> Your <strong>Microphone</strong> transcribes live right now, and <strong>System Audio</strong> saves safely in chunks. Add a Deepgram API key in Settings for <em>simultaneous live</em> transcription of both!';
    } else {
      el.engineInlineNotice.classList.add('hidden');
    }

    // Update meter group visibility
    const showMic = s.sourceMode === 'mic' || s.sourceMode === 'both';
    const showSys = s.sourceMode === 'system' || s.sourceMode === 'both';
    el.micMeterGroup.classList.toggle('hidden', !showMic);
    el.sysMeterGroup.classList.toggle('hidden', !showSys);
    el.meterDivider.classList.toggle('hidden', !(showMic && showSys));

    // Update source labels in legend
    el.legendMicLabel.textContent = s.micLabel || 'Microphone';
    el.legendSysLabel.textContent = s.sysLabel || 'System Audio';

    // Sync segmented pills
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.source === s.sourceMode);
    });

    if (el.sysDetectChip) {
      el.sysDetectChip.classList.toggle('hidden', !showSys);
      if (showSys) refreshDetectedSystemApps();
    }
  }

  async function refreshDetectedSystemApps() {
    if (!el.sysDetectChip || !state.audioEngine) return;
    const s = state.settings;
    if (s.sourceMode !== 'system' && s.sourceMode !== 'both') return;
    if (s.systemCaptureMode === 'picker') {
      el.sysDetectChip.className = 'sys-detect-chip';
      el.sysDetectText.textContent = 'Manual Browser Picker';
      return;
    }
    const info = await state.audioEngine.detectSystemAudioApps();
    if (!info || !info.ok || !info.wasapiAvailable) {
      el.sysDetectChip.className = 'sys-detect-chip';
      el.sysDetectText.textContent = 'Picker fallback (run Start-MedScribe.bat for auto)';
      return;
    }
    const apps = Array.isArray(info.apps) ? info.apps : [];
    const activeApps = apps.filter((a) => a.audioActive);
    const targetNames = ['zoom', 'teams', 'vsee', 'chrome', 'edge'];
    const detectedTargets = apps.filter((a) => targetNames.includes(a.id));

    if (activeApps.length > 0) {
      el.sysDetectChip.className = 'sys-detect-chip is-active';
      el.sysDetectText.textContent = `Auto: ${activeApps.map((a) => a.label).slice(0, 2).join(', ')} (Audio Active)`;
    } else if (detectedTargets.length > 0) {
      el.sysDetectChip.className = 'sys-detect-chip is-ready';
      el.sysDetectText.textContent = `Auto Ready: ${detectedTargets.map((a) => a.label).slice(0, 3).join(', ')}`;
    } else {
      el.sysDetectChip.className = 'sys-detect-chip is-ready';
      el.sysDetectText.textContent = 'Auto Ready: Zoom, Teams, VSee, Chrome';
    }
  }

  function updateControlsUI() {
    const sess = state.activeSession;
    const status = sess ? sess.status : 'idle';

    el.statusPill.className = 'status-pill';
    if (state.recording && !state.paused) {
      el.statusPill.classList.add('status-recording');
      el.statusText.textContent = 'Listening';
      el.footerChunkStatus.textContent = state.settings.recordAudioChunks ? 'Recording + chunking' : 'Recording live';
    } else if (state.recording && state.paused) {
      el.statusPill.classList.add('status-paused');
      el.statusText.textContent = 'Paused';
      el.footerChunkStatus.textContent = 'Paused';
    } else if (status === 'ended') {
      el.statusPill.classList.add('status-ended');
      el.statusText.textContent = 'Ended';
      el.footerChunkStatus.textContent = 'Session ended & preserved';
    } else {
      el.statusPill.className = 'status-pill';
      el.statusPill.classList.add('status-idle');
      el.statusText.textContent = 'Idle';
      el.footerChunkStatus.textContent = 'No active recording';
    }

    el.dockStartBtn.disabled = state.recording;
    el.dockEndBtn.disabled = !state.recording;
    el.dockPauseBtn.classList.toggle('hidden', !state.recording);
    el.dockPauseLabel.textContent = state.paused ? 'Resume' : 'Pause';
    el.dockPauseIcon.innerHTML = state.paused
      ? '<polygon points="6 4 20 12 6 20 6 4"></polygon>'
      : '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>';
  }

  function groupSegmentsIntoParagraphs(segments) {
    const groups = [];
    for (const seg of segments) {
      const prev = groups[groups.length - 1];
      if (prev && prev.source === seg.source && (seg.timestamp - prev.lastTs) < 45000) {
        prev.texts.push(seg.text);
        prev.lastTs = seg.timestamp;
      } else {
        groups.push({
          source: seg.source,
          startTs: seg.timestamp,
          lastTs: seg.timestamp,
          texts: [seg.text]
        });
      }
    }
    return groups;
  }

  function getSourceLabel(src) {
    return src === 'system' ? (state.settings.sysLabel || 'System Audio') : (state.settings.micLabel || 'Microphone');
  }

  function renderTranscript() {
    const sess = state.activeSession;
    const segments = (sess && sess.segments) || [];
    const esc = textUtils.escapeHtml;
    const view = state.settings.transcriptView || 'paragraph';

    const wc = textUtils.countWords(segments) + textUtils.countWords(state.interim.mic) + textUtils.countWords(state.interim.system);
    el.wordCount.textContent = `${wc} ${wc === 1 ? 'word' : 'words'}`;

    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    el.transcriptViewport.classList.toggle('mode-horizontal', view === 'horizontal');

    const hasContent = segments.length > 0 || Boolean(state.interim.mic || state.interim.system);
    el.transcriptEmptyState.classList.toggle('hidden', hasContent);
    el.transcriptContent.classList.toggle('hidden', !hasContent);

    if (!hasContent) {
      el.transcriptContent.innerHTML = '';
      el.jumpLatestBtn.classList.add('hidden');
      return;
    }

    let html = '';
    if (view === 'paragraph') {
      const groups = groupSegmentsIntoParagraphs(segments);
      for (const g of groups) {
        const cls = g.source === 'system' ? 'system' : 'mic';
        let interimTail = '';
        if (state.interim[g.source] && g === groups[groups.length - 1]) {
          interimTail = ` <span class="interim-text">${esc(state.interim[g.source])}</span>`;
        }
        html += `<div class="para-block src-${cls}">
          <div class="para-head">
            <span class="src-badge ${cls}">${esc(getSourceLabel(g.source))}</span>
            <span class="seg-time">${textUtils.formatShortTime(g.startTs)}</span>
          </div>
          <p class="para-text">${esc(g.texts.join(' '))}${interimTail}</p>
        </div>`;
      }
      // Show any interim whose source wasn't attached to the last paragraph
      const lastGroupSrc = groups.length ? groups[groups.length - 1].source : null;
      for (const src of ['mic', 'system']) {
        if (state.interim[src] && src !== lastGroupSrc) {
          html += `<div class="para-block src-${src}">
            <div class="para-head">
              <span class="src-badge ${src}">${esc(getSourceLabel(src))}</span>
              <span class="seg-time">live…</span>
            </div>
            <p class="para-text"><span class="interim-text">${esc(state.interim[src])}</span></p>
          </div>`;
        }
      }
    } else if (view === 'horizontal') {
      html = '<div class="horizontal-stream">';
      for (const seg of segments) {
        const cls = seg.source === 'system' ? 'system' : 'mic';
        html += `<div class="h-card src-${cls}">
          <div class="h-card-head">
            <span class="src-badge ${cls}">${esc(getSourceLabel(seg.source))}</span>
            <span class="seg-time">${textUtils.formatShortTime(seg.timestamp)}</span>
          </div>
          <div class="h-card-text">${esc(seg.text)}</div>
        </div>`;
      }
      for (const src of ['mic', 'system']) {
        if (state.interim[src]) {
          html += `<div class="h-card src-${src}">
            <div class="h-card-head">
              <span class="src-badge ${src}">${esc(getSourceLabel(src))}</span>
              <span class="seg-time">live…</span>
            </div>
            <div class="h-card-text interim-text">${esc(state.interim[src])}</div>
          </div>`;
        }
      }
      html += '</div>';
    } else {
      // timeline
      for (const seg of segments) {
        const cls = seg.source === 'system' ? 'system' : 'mic';
        html += `<div class="timeline-row">
          <span class="seg-time">${textUtils.formatShortTime(seg.timestamp)}</span>
          <span class="src-badge ${cls}">${esc(getSourceLabel(seg.source))}</span>
          <span class="timeline-text">${esc(seg.text)}</span>
        </div>`;
      }
      for (const src of ['mic', 'system']) {
        if (state.interim[src]) {
          html += `<div class="timeline-row">
            <span class="seg-time">live…</span>
            <span class="src-badge ${src}">${esc(getSourceLabel(src))}</span>
            <span class="timeline-text interim-text">${esc(state.interim[src])}</span>
          </div>`;
        }
      }
    }

    el.transcriptContent.innerHTML = html;

    // Auto-scroll INSIDE #transcriptViewport ONLY (never entire page!)
    if (state.mainAutoScroll) {
      if (view === 'horizontal') {
        el.transcriptViewport.scrollLeft = el.transcriptViewport.scrollWidth;
      } else {
        el.transcriptViewport.scrollTop = el.transcriptViewport.scrollHeight;
      }
      el.jumpLatestBtn.classList.add('hidden');
    }
  }

  function renderNotePanel() {
    const sess = state.activeSession;
    if (!sess) return;
    const tpl = summarizer.TEMPLATES[sess.templateId] || summarizer.TEMPLATES.soap;
    el.templateSelect.value = tpl.id;
    if (!sess.noteSections) sess.noteSections = summarizer.emptySections(tpl.id);
    if (!tpl.sections.some((s) => s.id === sess.activeTabId)) {
      sess.activeTabId = tpl.sections[0].id;
    }

    el.noteTabs.innerHTML = '';
    for (const sec of tpl.sections) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      const hasText = Boolean((sess.noteSections[sec.id] || '').trim());
      btn.className = 'note-tab' + (sec.id === sess.activeTabId ? ' active' : '') + (hasText ? ' has-content' : '');
      btn.innerHTML = `<span class="tab-dot"></span><span>${textUtils.escapeHtml(sec.label)}</span>`;
      btn.addEventListener('click', () => {
        sess.activeTabId = sec.id;
        renderNotePanel();
        el.noteTextarea.focus();
      });
      el.noteTabs.appendChild(btn);
    }

    const activeSec = tpl.sections.find((s) => s.id === sess.activeTabId) || tpl.sections[0];
    el.noteSectionHelper.textContent = activeSec.helper;
    el.noteTextarea.placeholder = `Click "Summarize to Note" to generate a concise ${activeSec.label} summary, or type manually...`;
    el.noteTextarea.value = sess.noteSections[activeSec.id] || '';
  }

  function renderPatientBar() {
    const sess = state.activeSession;
    if (!sess) return;
    el.patientNameInput.value = sess.patientName || '';
    el.sessionDateText.textContent = textUtils.formatSessionDate(sess.createdAt);
    el.sessionTimer.textContent = textUtils.formatDuration(sess.durationSec || 0);
    el.autoPunctuateChk.checked = sess.autoPunctuate !== false;
    el.medicalTermsChk.checked = sess.medicalTerms !== false;
  }

  function updateSessionsCountBadge() {
    const count = state.sessions.length;
    el.sessionsBtnLabel.textContent = `Sessions (${count})`;
    el.sessionsSummaryText.textContent = `${count} patient ${count === 1 ? 'session' : 'sessions'} stored locally`;
  }

  function updateVocabBadge() {
    el.vocabBtnLabel.textContent = `Vocabulary (${state.vocabulary.length})`;
  }

  async function refreshChunkCount() {
    if (!state.activeSession) {
      state.activeChunksCount = 0;
    } else {
      const metas = await db.getChunksMetaForSession(state.activeSession.id);
      state.activeChunksCount = metas.length;
    }
    el.chunksCountLabel.textContent = `${state.activeChunksCount} ${state.activeChunksCount === 1 ? 'chunk' : 'chunks'}`;
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    el.themeLabel.textContent = state.theme === 'dark' ? 'Light' : 'Dark';
    el.themeIcon.innerHTML = state.theme === 'dark'
      ? '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>'
      : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
  }

  function applyNoteVisibility() {
    const show = state.settings.noteVisible !== false;
    el.workspace.classList.toggle('note-hidden', !show);
    el.toggleNoteBtn.classList.toggle('active-outline', show);
  }

  function renderAll() {
    updateEngineHeaderAndNotice();
    renderPatientBar();
    renderTranscript();
    renderNotePanel();
    updateControlsUI();
    updateSessionsCountBadge();
    updateVocabBadge();
    applyNoteVisibility();
    el.languageSelect.value = state.settings.language || 'en-IN';
  }

  /* ---------------------------------------------------------------------
     Saved Sessions Drawer
     --------------------------------------------------------------------- */
  function openSessionsDrawer() {
    renderSessionsDrawerList();
    el.sessionsBackdrop.classList.remove('hidden');
    el.sessionsDrawer.classList.remove('hidden');
    el.sessionSearchInput.focus();
  }

  function closeSessionsDrawer() {
    el.sessionsBackdrop.classList.add('hidden');
    el.sessionsDrawer.classList.add('hidden');
  }

  function renderSessionsDrawerList() {
    const q = (el.sessionSearchInput.value || '').trim().toLowerCase();
    const esc = textUtils.escapeHtml;
    const filtered = state.sessions.filter((s) => {
      if (!q) return true;
      const name = (s.patientName || '').toLowerCase();
      const date = textUtils.formatSessionDate(s.createdAt).toLowerCase();
      const preview = (s.segments || []).map((x) => x.text).join(' ').toLowerCase();
      const noteText = Object.values(s.noteSections || {}).join(' ').toLowerCase();
      return name.includes(q) || date.includes(q) || preview.includes(q) || noteText.includes(q);
    });

    if (!filtered.length) {
      el.sessionsList.innerHTML = `<div class="empty-state" style="padding:36px 12px;">
        <p class="empty-desc">${q ? 'No saved patient sessions match your search.' : 'No saved sessions yet.'}</p>
      </div>`;
      return;
    }

    el.sessionsList.innerHTML = '';
    for (const s of filtered) {
      const isCurrent = state.activeSession && s.id === state.activeSession.id;
      const words = textUtils.countWords(s.segments || []);
      const hasNote = Object.values(s.noteSections || {}).some((v) => String(v || '').trim().length > 0);
      const preview = (s.segments && s.segments.length)
        ? s.segments.slice(0, 3).map((x) => x.text).join(' ')
        : '(No transcript recorded yet)';
      const badgeText = isCurrent ? 'Open Now' : (s.status === 'ended' ? 'Ended' : (words ? 'Saved' : 'Draft'));

      const card = document.createElement('div');
      card.className = 'session-item' + (isCurrent ? ' is-active' : '');
      card.innerHTML = `
        <div class="session-item-top">
          <div>
            <div class="session-item-name">${esc(s.patientName || 'Unnamed Patient')}</div>
            <div class="session-item-date">${esc(textUtils.formatSessionDate(s.createdAt))}</div>
          </div>
          <span class="session-status-badge ${isCurrent ? 'active' : ''}">${badgeText}</span>
        </div>
        <div class="session-item-meta">
          <span>${words} words</span>
          <span>• ${textUtils.formatDuration(s.durationSec || 0)}</span>
          ${hasNote ? '<span>• Note ready</span>' : ''}
        </div>
        <div class="session-item-preview">${esc(preview)}</div>
        <div class="session-item-actions">
          <div class="btn-row">
            <button type="button" class="btn-primary btn-sm" data-action="open">${isCurrent ? 'Viewing' : 'Open Session'}</button>
            <button type="button" class="chip-btn" data-action="txt" title="Export TXT">TXT</button>
          </div>
          <button type="button" class="chip-btn chip-danger-hover" data-action="delete" title="Delete session">Delete</button>
        </div>
      `;

      card.querySelector('[data-action="open"]').addEventListener('click', () => handleOpenSession(s.id));
      card.querySelector('[data-action="txt"]').addEventListener('click', () => {
        exporters.exportTXT(s, {
          scope: 'both',
          micLabel: state.settings.micLabel,
          sysLabel: state.settings.sysLabel
        });
        toast('Exported session as TXT.', 'success');
      });
      card.querySelector('[data-action="delete"]').addEventListener('click', () => handleDeleteSession(s.id, s.patientName));
      el.sessionsList.appendChild(card);
    }
  }

  /* ---------------------------------------------------------------------
     Vocabulary Modal
     --------------------------------------------------------------------- */
  function renderVocabChips() {
    const esc = textUtils.escapeHtml;
    el.vocabChips.innerHTML = '';
    for (let i = 0; i < state.vocabulary.length; i++) {
      const term = state.vocabulary[i];
      const chip = document.createElement('span');
      chip.className = 'vocab-chip';
      chip.innerHTML = `<span>${esc(term)}</span><button type="button" class="vocab-remove" aria-label="Remove ${esc(term)}">&times;</button>`;
      chip.querySelector('button').addEventListener('click', async () => {
        state.vocabulary.splice(i, 1);
        await db.setKV('vocabulary', state.vocabulary);
        updateVocabBadge();
        renderVocabChips();
        state.audioEngine.updateVocabularyLive(state.vocabulary);
      });
      el.vocabChips.appendChild(chip);
    }
  }

  async function addVocabTerms() {
    const raw = (el.vocabInput.value || '').trim();
    if (!raw) return;
    const parts = raw.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    let added = 0;
    for (const p of parts) {
      if (!state.vocabulary.some((t) => t.toLowerCase() === p.toLowerCase())) {
        state.vocabulary.push(p);
        added += 1;
      }
    }
    el.vocabInput.value = '';
    if (added) {
      await db.setKV('vocabulary', state.vocabulary);
      updateVocabBadge();
      renderVocabChips();
      state.audioEngine.updateVocabularyLive(state.vocabulary);
      toast(`Added ${added} medical ${added === 1 ? 'term' : 'terms'}.`, 'success');
    }
  }

  /* ---------------------------------------------------------------------
     Settings Modal
     --------------------------------------------------------------------- */
  async function openSettingsModal() {
    const s = state.settings;
    const radio = document.querySelector(`input[name="sttEngine"][value="${s.engine}"]`);
    if (radio) radio.checked = true;
    el.deepgramKeyInput.value = s.deepgramApiKey || '';
    el.dgModelSelect.value = s.dgModel || 'nova-3-medical';
    el.micLabelInput.value = s.micLabel || 'Microphone';
    el.sysLabelInput.value = s.sysLabel || 'System Audio';
    el.autosaveIntervalSelect.value = String(s.autosaveIntervalMs || 2000);
    el.chunkDurationSelect.value = String(s.chunkDurationMs || 30000);
    el.recordAudioChunksChk.checked = s.recordAudioChunks !== false;
    el.autoShowSystemTipChk.checked = s.autoShowSystemTip !== false;
    el.summarizerModeSelect.value = s.summarizerMode || 'local';
    el.aiApiKeyInput.value = s.aiApiKey || '';
    el.dgTestStatus.classList.add('hidden');
    syncSettingsVisibility();

    // Populate microphones
    const mics = await state.audioEngine.listMicrophones();
    el.micDeviceSelect.innerHTML = '<option value="">System Default Microphone</option>';
    mics.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microphone ${idx + 1}`;
      el.micDeviceSelect.appendChild(opt);
    });
    el.micDeviceSelect.value = s.micDeviceId || '';
    if (el.systemCaptureModeSelect) {
      el.systemCaptureModeSelect.value = s.systemCaptureMode || 'auto';
    }

    el.settingsModal.classList.remove('hidden');
  }

  function syncSettingsVisibility() {
    const selEngine = document.querySelector('input[name="sttEngine"]:checked');
    const isDg = selEngine && selEngine.value === 'deepgram';
    el.deepgramKeyGroup.style.opacity = isDg ? '1' : '0.68';
    el.aiKeyGroup.style.opacity = el.summarizerModeSelect.value === 'local' ? '0.55' : '1';
  }

  async function saveSettingsFromModal() {
    const selEngine = document.querySelector('input[name="sttEngine"]:checked');
    const nextEngine = selEngine ? selEngine.value : 'browser';
    const keyVal = (el.deepgramKeyInput.value || '')
      .trim()
      .replace(/^['"]+|['"]+$/g, '')
      .replace(/^(token|bearer)\s+/i, '')
      .trim();
    el.deepgramKeyInput.value = keyVal;
    if (nextEngine === 'deepgram' && !keyVal) {
      toast('Please paste a Deepgram API key, or keep Built-in Browser Speech selected.', 'warn');
      el.deepgramKeyInput.focus();
      return;
    }

    state.settings = {
      ...state.settings,
      engine: nextEngine,
      deepgramApiKey: keyVal,
      dgModel: el.dgModelSelect.value || 'nova-3-medical',
      systemCaptureMode: (el.systemCaptureModeSelect && el.systemCaptureModeSelect.value) || 'auto',
      micDeviceId: el.micDeviceSelect.value || '',
      micLabel: (el.micLabelInput.value || '').trim() || 'Microphone',
      sysLabel: (el.sysLabelInput.value || '').trim() || 'System Audio',
      autosaveIntervalMs: Number(el.autosaveIntervalSelect.value) || 2000,
      chunkDurationMs: Number(el.chunkDurationSelect.value) || 30000,
      recordAudioChunks: el.recordAudioChunksChk.checked,
      autoShowSystemTip: el.autoShowSystemTipChk.checked,
      summarizerMode: el.summarizerModeSelect.value || 'local',
      aiApiKey: (el.aiApiKeyInput.value || '').trim()
    };

    await db.setKV('settings', state.settings);
    restartAutosaveLoop();
    updateEngineHeaderAndNotice();
    renderTranscript();
    el.settingsModal.classList.add('hidden');
    toast('Settings saved locally.', 'success');
  }

  /* ---------------------------------------------------------------------
     Audio Chunks Manager Modal
     --------------------------------------------------------------------- */
  async function openChunksModal() {
    if (!state.activeSession) return;
    const metas = await db.getChunksMetaForSession(state.activeSession.id);
    const totalSize = metas.reduce((sum, c) => sum + (c.size || 0), 0);
    el.chunksModalSubtitle.textContent = `${metas.length} chunks (${textUtils.formatBytes(totalSize)}) saved for ${state.activeSession.patientName || 'Unnamed Patient'}.`;

    const hasMic = metas.some((c) => c.source === 'mic');
    const hasSys = metas.some((c) => c.source === 'system');
    const hasPending = metas.some((c) => !c.transcribed);
    el.downloadMicAudioBtn.disabled = !hasMic;
    el.downloadSysAudioBtn.disabled = !hasSys;
    el.deleteSessionChunksBtn.disabled = !metas.length;
    el.transcribeChunksBtn.disabled = !hasPending;

    if (!metas.length) {
      el.chunksList.innerHTML = '<p class="field-help">No audio chunks saved for this patient yet. Chunks are saved automatically during recording for long consultation safety.</p>';
    } else {
      el.chunksList.innerHTML = '';
      for (const c of metas) {
        const cls = c.source === 'system' ? 'system' : 'mic';
        const row = document.createElement('div');
        row.className = 'chunk-row';
        row.innerHTML = `
          <div class="chunk-row-meta">
            <span class="src-badge ${cls}">${textUtils.escapeHtml(getSourceLabel(c.source))}</span>
            <strong>Chunk #${c.seq + 1}</strong>
            <span class="seg-time">${textUtils.formatShortTime(c.createdAt)}</span>
            <span class="muted">${textUtils.formatBytes(c.size)}</span>
          </div>
          <span class="session-status-badge">${c.transcribed ? 'Transcribed' : 'Audio saved'}</span>
        `;
        el.chunksList.appendChild(row);
      }
    }
    el.chunksModal.classList.remove('hidden');
  }

  async function downloadCombinedAudio(source) {
    if (!state.activeSession) return;
    const chunks = await db.getChunksForSession(state.activeSession.id, source);
    if (!chunks.length) {
      toast(`No ${source} audio chunks found.`, 'warn');
      return;
    }
    const mime = chunks[0].mimeType || 'audio/webm';
    const blob = new Blob(chunks.map((c) => c.blob), { type: mime });
    const base = textUtils.buildExportFilename(state.activeSession, 'webm').replace(/\.webm$/, '');
    exporters.triggerDownload(blob, `${base}_${source}.webm`);
    toast(`Downloaded ${source} recording (.webm).`, 'success');
  }

  /* ---------------------------------------------------------------------
     Export & Summarize Actions
     --------------------------------------------------------------------- */
  function getExportOptions() {
    return {
      scope: el.exportScopeSelect.value || 'both',
      micLabel: state.settings.micLabel || 'Microphone',
      sysLabel: state.settings.sysLabel || 'System Audio'
    };
  }

  async function handleSummarize() {
    if (!state.activeSession) return;
    if (!state.activeSession.segments.length) {
      toast('Record or dictate a consultation transcript first.', 'warn');
      return;
    }
    const origText = el.summarizeNoteBtn.innerHTML;
    el.summarizeNoteBtn.disabled = true;
    el.summarizeNoteBtn.textContent = 'Summarizing…';
    try {
      const res = await summarizer.summarize(state.activeSession, {
        summarizerMode: state.settings.summarizerMode,
        aiApiKey: state.settings.aiApiKey,
        micLabel: state.settings.micLabel,
        sysLabel: state.settings.sysLabel
      });
      state.activeSession.noteSections = res.sections;
      markDirty();
      await saveCurrentSessionNow(false);
      renderNotePanel();
      toast(`Structured clinical note generated via ${res.engine}.`, 'success');
    } catch (err) {
      toast((err && err.message) || 'Could not summarize transcript.', 'error');
    } finally {
      el.summarizeNoteBtn.disabled = false;
      el.summarizeNoteBtn.innerHTML = origText;
    }
  }

  /* ---------------------------------------------------------------------
     Event Binding
     --------------------------------------------------------------------- */
  function bindEvents() {
    // Theme toggle
    el.themeToggleBtn.addEventListener('click', async () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      await db.setKV('theme', state.theme);
    });

    // Consent banner
    el.consentAcceptBtn.addEventListener('click', async () => {
      state.consentAccepted = true;
      await db.setKV('consentAccepted', true);
      el.consentBanner.classList.add('hidden');
      toast('Consent confirmed. Ready to record.', 'success');
    });

    // Language dropdown
    el.languageSelect.addEventListener('change', async () => {
      state.settings.language = el.languageSelect.value;
      await db.setKV('settings', state.settings);
      updateEngineHeaderAndNotice();
      if (state.recording) {
        toast('Language saved — will apply on next Start.', 'warn');
      }
    });

    // Toggle Clinical Note Panel
    el.toggleNoteBtn.addEventListener('click', async () => {
      state.settings.noteVisible = !(state.settings.noteVisible !== false);
      await db.setKV('settings', state.settings);
      applyNoteVisibility();
    });

    // Audio Source Segmented Control
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = btn.dataset.source;
        if (state.recording) {
          toast('Click End before changing audio input source.', 'warn');
          return;
        }
        state.settings.sourceMode = next;
        if (state.activeSession) state.activeSession.sourceMode = next;
        await db.setKV('settings', state.settings);
        updateEngineHeaderAndNotice();
      });
    });

    // Patient Name (autosave debounced)
    let nameDebounce;
    el.patientNameInput.addEventListener('input', () => {
      if (!state.activeSession) return;
      state.activeSession.patientName = el.patientNameInput.value;
      markDirty();
      clearTimeout(nameDebounce);
      nameDebounce = setTimeout(() => saveCurrentSessionNow(true).catch(() => {}), 450);
    });

    // New Patient buttons (Bar + Dock + Drawer)
    el.newPatientBarBtn.addEventListener('click', handleNewPatient);
    el.dockNewPatientBtn.addEventListener('click', handleNewPatient);
    el.drawerNewPatientBtn.addEventListener('click', handleNewPatient);

    // Start / Pause / End
    el.dockStartBtn.addEventListener('click', startRecording);
    el.dockPauseBtn.addEventListener('click', togglePause);
    el.dockEndBtn.addEventListener('click', endRecording);

    // F9 shortcut (Start / End)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'F9') {
        e.preventDefault();
        if (state.recording) endRecording();
        else startRecording();
      }
      if (e.key === 'Escape') {
        if (!el.confirmModal.classList.contains('hidden')) resolveConfirm(false);
        else if (!el.sessionsDrawer.classList.contains('hidden')) closeSessionsDrawer();
        else ['vocabModal', 'settingsModal', 'chunksModal', 'helpModal'].forEach((id) => el[id].classList.add('hidden'));
      }
    });

    // Transcript options & actions
    el.autoPunctuateChk.addEventListener('change', () => {
      if (!state.activeSession) return;
      state.activeSession.autoPunctuate = el.autoPunctuateChk.checked;
      markDirty();
    });
    el.medicalTermsChk.addEventListener('change', () => {
      if (!state.activeSession) return;
      state.activeSession.medicalTerms = el.medicalTermsChk.checked;
      markDirty();
    });

    el.formatTextBtn.addEventListener('click', async () => {
      if (!state.activeSession || !state.activeSession.segments.length) {
        toast('No transcript text to format yet.', 'warn');
        return;
      }
      state.activeSession.segments = textUtils.formatTranscriptSegments(state.activeSession.segments, {
        autoPunctuate: state.activeSession.autoPunctuate !== false,
        medicalTerms: state.activeSession.medicalTerms !== false,
        vocabulary: state.vocabulary
      });
      markDirty();
      await saveCurrentSessionNow(false);
      renderTranscript();
      toast('Formatted punctuation and medical terms.', 'success');
    });

    el.clearTranscriptBtn.addEventListener('click', async () => {
      if (!state.activeSession || (!state.activeSession.segments.length && !state.interim.mic && !state.interim.system)) {
        return;
      }
      const ok = await askConfirm(
        'Clear Current Transcript?',
        `Clear the transcript for "${state.activeSession.patientName || 'Unnamed Patient'}"? Your Structured Clinical Note will stay untouched.`,
        'Clear Transcript'
      );
      if (!ok) return;
      state.activeSession.segments = [];
      state.interim = { mic: '', system: '' };
      markDirty();
      await saveCurrentSessionNow(false);
      renderTranscript();
      toast('Transcript cleared.', 'success');
    });

    el.copyTranscriptBtn.addEventListener('click', async () => {
      if (!state.activeSession || !state.activeSession.segments.length) {
        toast('Nothing to copy yet.', 'warn');
        return;
      }
      const txt = state.activeSession.segments
        .map((s) => `[${textUtils.formatShortTime(s.timestamp)}] [${getSourceLabel(s.source)}] ${s.text}`)
        .join('\n');
      try {
        await navigator.clipboard.writeText(txt);
        toast('Transcript copied to clipboard.', 'success');
      } catch (_e) {
        toast('Could not access clipboard.', 'error');
      }
    });

    // Transcript view switch (Paragraph / Horizontal / Timeline)
    document.querySelectorAll('.view-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.settings.transcriptView = btn.dataset.view;
        state.mainAutoScroll = true;
        await db.setKV('settings', state.settings);
        renderTranscript();
      });
    });

    // Smart auto-scroll detection — Main Transcript Viewport
    el.transcriptViewport.addEventListener('scroll', () => {
      const isHoriz = state.settings.transcriptView === 'horizontal';
      const dist = isHoriz
        ? (el.transcriptViewport.scrollWidth - el.transcriptViewport.scrollLeft - el.transcriptViewport.clientWidth)
        : (el.transcriptViewport.scrollHeight - el.transcriptViewport.scrollTop - el.transcriptViewport.clientHeight);
      state.mainAutoScroll = dist < 44;
      el.jumpLatestBtn.classList.toggle('hidden', state.mainAutoScroll);
    });
    el.jumpLatestBtn.addEventListener('click', () => {
      state.mainAutoScroll = true;
      if (state.settings.transcriptView === 'horizontal') {
        el.transcriptViewport.scrollLeft = el.transcriptViewport.scrollWidth;
      } else {
        el.transcriptViewport.scrollTop = el.transcriptViewport.scrollHeight;
      }
      el.jumpLatestBtn.classList.add('hidden');
    });

    // Inline notice quick link
    el.engineInlineNoticeBtn.addEventListener('click', openSettingsModal);

    // Clinical Note Template, Macros & Editing
    el.templateSelect.addEventListener('change', () => {
      if (!state.activeSession) return;
      const nextTpl = el.templateSelect.value;
      const tplDef = summarizer.TEMPLATES[nextTpl] || summarizer.TEMPLATES.soap;
      state.activeSession.templateId = tplDef.id;
      if (!state.activeSession.noteSections) state.activeSession.noteSections = {};
      for (const s of tplDef.sections) {
        if (typeof state.activeSession.noteSections[s.id] !== 'string') {
          state.activeSession.noteSections[s.id] = '';
        }
      }
      state.activeSession.activeTabId = tplDef.sections[0].id;
      markDirty();
      renderNotePanel();
      saveCurrentSessionNow(true).catch(() => {});
    });

    document.querySelectorAll('.macro-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.activeSession) return;
        const m = summarizer.MACROS[btn.dataset.macro];
        if (!m) return;
        const tab = state.activeSession.activeTabId;
        const cur = (state.activeSession.noteSections[tab] || '').trim();
        state.activeSession.noteSections[tab] = cur ? `${cur}\n${m.text}` : m.text;
        markDirty();
        renderNotePanel();
        el.noteTextarea.focus();
      });
    });

    let noteDebounce;
    el.noteTextarea.addEventListener('input', () => {
      if (!state.activeSession) return;
      const tab = state.activeSession.activeTabId;
      state.activeSession.noteSections[tab] = el.noteTextarea.value;
      markDirty();
      // Update dot indicator on active tab immediately
      const activeBtn = el.noteTabs.querySelector('.note-tab.active');
      if (activeBtn) activeBtn.classList.toggle('has-content', Boolean(el.noteTextarea.value.trim()));
      clearTimeout(noteDebounce);
      noteDebounce = setTimeout(() => saveCurrentSessionNow(true).catch(() => {}), 450);
    });

    el.sendToTabBtn.addEventListener('click', () => {
      if (!state.activeSession || !state.activeSession.segments.length) {
        toast('No transcript to send yet.', 'warn');
        return;
      }
      const tab = state.activeSession.activeTabId;
      const formatted = state.activeSession.segments
        .map((s) => `[${getSourceLabel(s.source)}] ${s.text}`)
        .join('\n');
      const cur = (state.activeSession.noteSections[tab] || '').trim();
      state.activeSession.noteSections[tab] = cur ? `${cur}\n\n${formatted}` : formatted;
      markDirty();
      renderNotePanel();
      toast('Copied transcript into active note tab (original transcript kept intact).', 'success');
    });

    el.summarizeNoteBtn.addEventListener('click', handleSummarize);

    // Exporters
    el.exportTxtBtn.addEventListener('click', () => {
      if (!state.activeSession) return;
      exporters.exportTXT(state.activeSession, getExportOptions());
      toast('Downloaded TXT file to your Downloads folder.', 'success');
    });
    el.exportDocxBtn.addEventListener('click', () => {
      if (!state.activeSession) return;
      try {
        exporters.exportDOCX(state.activeSession, getExportOptions());
        toast('Downloaded Word (.docx) file to your Downloads folder.', 'success');
      } catch (err) {
        toast(`DOCX export error: ${err.message}`, 'error');
      }
    });
    el.exportPdfBtn.addEventListener('click', () => {
      if (!state.activeSession) return;
      try {
        const res = exporters.exportPDF(state.activeSession, getExportOptions());
        if (res === 'print-fallback') {
          toast('Detected non-Latin script — opened Print view. Choose "Save as PDF".', 'warn');
        } else {
          toast('Downloaded PDF file to your Downloads folder.', 'success');
        }
      } catch (err) {
        toast(`PDF export error: ${err.message}`, 'error');
      }
    });
    el.printNoteBtn.addEventListener('click', () => {
      if (!state.activeSession) return;
      exporters.printView(state.activeSession, getExportOptions());
    });

    // Saved Sessions Drawer
    el.openSessionsBtn.addEventListener('click', openSessionsDrawer);
    el.closeSessionsBtn.addEventListener('click', closeSessionsDrawer);
    el.sessionsBackdrop.addEventListener('click', closeSessionsDrawer);
    el.sessionSearchInput.addEventListener('input', renderSessionsDrawerList);

    el.backupAllBtn.addEventListener('click', async () => {
      const payload = await db.exportAllJSON();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const dateStr = new Date().toISOString().slice(0, 10);
      exporters.triggerDownload(blob, `MedScribe_Backup_${dateStr}.json`);
      toast('Exported full local backup (.json).', 'success');
    });

    el.restoreBackupInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const txt = await file.text();
        const data = JSON.parse(txt);
        const count = await db.importAllJSON(data);
        state.sessions = await db.getAllSessions();
        const savedVocab = await db.getKV('vocabulary', null);
        if (Array.isArray(savedVocab) && savedVocab.length) state.vocabulary = savedVocab;
        updateSessionsCountBadge();
        updateVocabBadge();
        renderSessionsDrawerList();
        toast(`Restored ${count} patient sessions from backup.`, 'success');
      } catch (err) {
        toast(`Restore failed: ${err.message}`, 'error');
      }
    });

    // Vocabulary modal
    el.openVocabBtn.addEventListener('click', () => {
      renderVocabChips();
      el.vocabModal.classList.remove('hidden');
      el.vocabInput.focus();
    });
    el.vocabAddBtn.addEventListener('click', addVocabTerms);
    el.vocabInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addVocabTerms(); }
    });
    el.vocabResetBtn.addEventListener('click', async () => {
      state.vocabulary = [...textUtils.DEFAULT_VOCABULARY];
      await db.setKV('vocabulary', state.vocabulary);
      updateVocabBadge();
      renderVocabChips();
      toast('Vocabulary reset to default 9 terms.', 'success');
    });

    // Settings modal
    el.openSettingsBtn.addEventListener('click', openSettingsModal);
    document.querySelectorAll('input[name="sttEngine"]').forEach((r) => r.addEventListener('change', syncSettingsVisibility));
    el.deepgramKeyInput.addEventListener('input', () => {
      if ((el.deepgramKeyInput.value || '').trim()) {
        const dgRadio = document.querySelector('input[name="sttEngine"][value="deepgram"]');
        if (dgRadio && !dgRadio.checked) {
          dgRadio.checked = true;
          syncSettingsVisibility();
        }
      }
    });
    el.summarizerModeSelect.addEventListener('change', syncSettingsVisibility);
    el.toggleDgKeyBtn.addEventListener('click', () => {
      const isPwd = el.deepgramKeyInput.type === 'password';
      el.deepgramKeyInput.type = isPwd ? 'text' : 'password';
      el.toggleDgKeyBtn.textContent = isPwd ? 'Hide' : 'Show';
    });
    el.testDgKeyBtn.addEventListener('click', async () => {
      el.dgTestStatus.className = 'test-status';
      el.dgTestStatus.textContent = 'Testing connection…';
      el.dgTestStatus.classList.remove('hidden');
      try {
        const cleaned = (el.deepgramKeyInput.value || '')
          .trim()
          .replace(/^['"]+|['"]+$/g, '')
          .replace(/^(token|bearer)\s+/i, '')
          .trim();
        el.deepgramKeyInput.value = cleaned;
        await state.audioEngine.testDeepgramKey(cleaned);
        const dgRadio = document.querySelector('input[name="sttEngine"][value="deepgram"]');
        if (dgRadio) {
          dgRadio.checked = true;
          syncSettingsVisibility();
        }
        el.dgTestStatus.className = 'test-status ok';
        el.dgTestStatus.textContent = 'Connection successful! Deepgram Live (Mic + System Audio) is ready — click Save Settings.';
      } catch (err) {
        el.dgTestStatus.className = 'test-status err';
        el.dgTestStatus.textContent = err.message;
      }
    });
    el.saveSettingsBtn.addEventListener('click', saveSettingsFromModal);

    // Chunks modal
    el.openChunksBtn.addEventListener('click', openChunksModal);
    el.downloadMicAudioBtn.addEventListener('click', () => downloadCombinedAudio('mic'));
    el.downloadSysAudioBtn.addEventListener('click', () => downloadCombinedAudio('system'));
    el.deleteSessionChunksBtn.addEventListener('click', async () => {
      if (!state.activeSession) return;
      const ok = await askConfirm(
        'Delete Saved Audio Chunks?',
        'Delete the audio backup chunks for this patient? Your text transcript and clinical note will remain completely safe.',
        'Delete Audio'
      );
      if (!ok) return;
      await db.deleteChunksForSession(state.activeSession.id);
      await refreshChunkCount();
      el.chunksModal.classList.add('hidden');
      toast('Audio chunks deleted.', 'success');
    });
    el.transcribeChunksBtn.addEventListener('click', async () => {
      if (!state.activeSession) return;
      if (!state.settings.deepgramApiKey) {
        toast('Add a Deepgram API key in Settings first to transcribe saved chunks.', 'warn');
        el.chunksModal.classList.add('hidden');
        openSettingsModal();
        return;
      }
      el.transcribeChunksBtn.disabled = true;
      el.transcribeChunksBtn.textContent = 'Transcribing…';
      try {
        const added = await state.audioEngine.transcribeSavedChunks(state.activeSession.id, {
          deepgramApiKey: state.settings.deepgramApiKey,
          dgModel: state.settings.dgModel,
          language: state.settings.language
        });
        if (added.length) {
          state.activeSession.segments.push(...added);
          state.activeSession.segments.sort((a, b) => a.timestamp - b.timestamp);
          markDirty();
          await saveCurrentSessionNow(false);
          renderTranscript();
          toast(`Transcribed ${added.length} utterances from saved audio chunks!`, 'success');
        } else {
          toast('No speech detected in the saved audio chunks.', 'warn');
        }
        await openChunksModal();
      } catch (err) {
        toast(err.message, 'error');
        el.transcribeChunksBtn.disabled = false;
      } finally {
        el.transcribeChunksBtn.textContent = 'Transcribe Chunks (Deepgram)';
      }
    });

    // Help modal
    el.openHelpBtn.addEventListener('click', () => el.helpModal.classList.remove('hidden'));

    // Close modal buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => el[btn.dataset.closeModal].classList.add('hidden'));
    });
    ['vocabModal', 'settingsModal', 'chunksModal', 'helpModal'].forEach((id) => {
      el[id].addEventListener('click', (e) => {
        if (e.target === el[id]) el[id].classList.add('hidden');
      });
    });

    // Confirm modal
    el.confirmOkBtn.addEventListener('click', () => resolveConfirm(true));
    el.confirmCancelBtn.addEventListener('click', () => resolveConfirm(false));
    el.confirmCloseBtn.addEventListener('click', () => resolveConfirm(false));

    // Safety save on page hide / tab close
    window.addEventListener('beforeunload', () => {
      if (state.activeSession) {
        try {
          window.localStorage.setItem('medscribe_live_emergency', JSON.stringify(state.activeSession));
        } catch (_e) { /* ignore */ }
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && state.dirty) {
        saveCurrentSessionNow(true).catch(() => {});
      }
    });
  }

  /* ---------------------------------------------------------------------
     Bootstrap
     --------------------------------------------------------------------- */
  async function init() {
    cacheElements();
    state.micBars = buildMeterBars(el.micMeterBars, 12);
    state.sysBars = buildMeterBars(el.sysMeterBars, 12);

    state.audioEngine = new AudioEngine({
      onLevel: (src, pct) => updateMeter(src, pct),
      onInterim: handleInterim,
      onFinal: (sid, src, text) => appendFinalSegment(sid, src, text, false),
      onChunkSaved: (sid) => {
        if (state.activeSession && sid === state.activeSession.id) {
          state.activeChunksCount += 1;
          el.chunksCountLabel.textContent = `${state.activeChunksCount} ${state.activeChunksCount === 1 ? 'chunk' : 'chunks'}`;
        }
      },
      onWarning: (msg) => toast(msg, 'warn'),
      onExternalStop: () => {
        if (state.recording) endRecording();
      }
    });
    state.audioEngine.setElapsedGetter(() => (state.activeSession ? state.activeSession.durationSec || 0 : 0));

    try {
      await db.init();
    } catch (_e) {
      // Fall back gracefully to localStorage/in-memory
    }

    // Load preferences
    const savedSettings = await db.getKV('settings', null);
    if (savedSettings && typeof savedSettings === 'object') {
      state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    }
    const savedVocab = await db.getKV('vocabulary', null);
    if (Array.isArray(savedVocab) && savedVocab.length) {
      state.vocabulary = savedVocab;
    }
    const savedTheme = await db.getKV('theme', 'light');
    applyTheme(savedTheme);

    state.consentAccepted = Boolean(await db.getKV('consentAccepted', false));
    el.consentBanner.classList.toggle('hidden', state.consentAccepted);

    // Load saved sessions (and recover emergency snapshot if newer)
    state.sessions = await db.getAllSessions();
    try {
      const emRaw = window.localStorage.getItem('medscribe_live_emergency');
      if (emRaw) {
        const em = JSON.parse(emRaw);
        if (em && em.id) {
          const existing = state.sessions.find((s) => s.id === em.id);
          if (!existing || (em.updatedAt || 0) > (existing.updatedAt || 0)) {
            await db.saveSession(em);
            state.sessions = await db.getAllSessions();
          }
        }
        window.localStorage.removeItem('medscribe_live_emergency');
      }
    } catch (_e) { /* ignore */ }

    const lastActiveId = await db.getKV('activeSessionId', null);
    let initial = lastActiveId ? state.sessions.find((s) => s.id === lastActiveId) : null;
    if (!initial && state.sessions.length) initial = state.sessions[0];
    if (!initial) {
      initial = createNewSessionObject();
      state.activeSession = initial;
      await saveCurrentSessionNow(true);
    } else {
      state.activeSession = initial;
      if (!state.activeSession.noteSections) {
        state.activeSession.noteSections = summarizer.emptySections(state.activeSession.templateId || 'soap');
      }
      if (state.activeSession.status === 'recording' || state.activeSession.status === 'paused') {
        // Recover gracefully after unexpected browser close
        state.activeSession.status = 'ended';
        await saveCurrentSessionNow(true);
      }
    }

    await refreshChunkCount();
    bindEvents();
    renderAll();
    restartAutosaveLoop();
    setInterval(() => {
      if (state.settings.sourceMode === 'system' || state.settings.sourceMode === 'both') {
        refreshDetectedSystemApps();
      }
    }, 3000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
