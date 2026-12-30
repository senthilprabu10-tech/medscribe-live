/* =====================================================================
   MedScribe Live — Text Formatting, Auto-Punctuation & Medical Vocabulary
   ===================================================================== */
(function (global) {
  'use strict';

  const DEFAULT_VOCABULARY = [
    'Paracetamol',
    'Metformin',
    'Amlodipine',
    'Azithromycin',
    'Pantoprazole',
    'HbA1c',
    'SpO2',
    'Hypertension',
    'Dyspnea'
  ];

  // Common clinical acronyms/casing corrections applied when "Medical terms" is enabled
  const CLINICAL_CASE_MAP = [
    [/\bbp\b/gi, 'BP'],
    [/\bhr\b/gi, 'HR'],
    [/\brr\b/gi, 'RR'],
    [/\bspo2\b/gi, 'SpO2'],
    [/\bsao2\b/gi, 'SaO2'],
    [/\bhba1c\b/gi, 'HbA1c'],
    [/\ba1c\b/gi, 'A1c'],
    [/\bcbc\b/gi, 'CBC'],
    [/\becg\b/gi, 'ECG'],
    [/\bekg\b/gi, 'EKG'],
    [/\becho\b/gi, 'ECHO'],
    [/\bmri\b/gi, 'MRI'],
    [/\bct\b/gi, 'CT'],
    [/\bcrp\b/gi, 'CRP'],
    [/\besr\b/gi, 'ESR'],
    [/\blft\b/gi, 'LFT'],
    [/\brft\b/gi, 'RFT'],
    [/\btsh\b/gi, 'TSH'],
    [/\buti\b/gi, 'UTI'],
    [/\burti\b/gi, 'URTI'],
    [/\blrti\b/gi, 'LRTI'],
    [/\bgerd\b/gi, 'GERD'],
    [/\bcopd\b/gi, 'COPD'],
    [/\bbmi\b/gi, 'BMI'],
    [/\bnkda\b/gi, 'NKDA'],
    [/\bros\b/gi, 'ROS'],
    [/\bhpi\b/gi, 'HPI'],
    [/\bsoap\b/gi, 'SOAP'],
    [/\bhtn\b/gi, 'HTN'],
    [/\bdm\b/gi, 'DM'],
    [/\bt2dm\b/gi, 'T2DM'],
    [/\bfbs\b/gi, 'FBS'],
    [/\bppbs\b/gi, 'PPBS'],
    [/\brbs\b/gi, 'RBS'],
    [/\biv\b/gi, 'IV'],
    [/\bim\b/gi, 'IM'],
    [/\bmmhg\b/gi, 'mmHg'],
    [/\bmg\b/gi, 'mg'],
    [/\bmcg\b/gi, 'mcg'],
    [/\bml\b/gi, 'mL'],
    [/\bprn\b/gi, 'PRN'],
    [/\bsos\b/gi, 'SOS'],
    [/\bqid\b/gi, 'QID'],
    [/\btid\b/gi, 'TID'],
    [/\bbd\b/gi, 'BD'],
    [/\bod\b/gi, 'OD']
  ];

  // Spoken punctuation cues (e.g., user says "comma", "period", "full stop")
  const SPOKEN_PUNCT = [
    [/\s+\bfull stop\b/gi, '.'],
    [/\s+\bperiod\b/gi, '.'],
    [/\s+\bcomma\b/gi, ','],
    [/\s+\bquestion mark\b/gi, '?'],
    [/\s+\bnew line\b/gi, '\n'],
    [/\s+\bcolon\b/gi, ':']
  ];

  const QUESTION_STARTERS = /^(do|does|did|can|could|would|will|should|have|has|had|are|is|were|was|when|where|why|how|what|which|who|any)\b/i;

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function applyMedicalTerms(text, vocabList) {
    if (!text) return '';
    let out = text;
    for (const [re, replacement] of CLINICAL_CASE_MAP) {
      out = out.replace(re, replacement);
    }
    if (Array.isArray(vocabList)) {
      for (const term of vocabList) {
        const clean = String(term || '').trim();
        if (!clean || clean.length < 2) continue;
        const re = new RegExp('\\b' + escapeRegex(clean) + '\\b', 'gi');
        out = out.replace(re, clean);
      }
    }
    // Common dosage & clinical measurement formatting like "500 mg", "98%", "100.2 °F"
    out = out.replace(/(\d)(mg|mcg|mL|kg|mmHg)\b/gi, '$1 $2');
    out = out.replace(/(\d)\s+percent\b/gi, '$1%');
    out = out.replace(/(\d(?:\.\d)?)\s*([fc])\b(?=\s|[.,;!?]|$)/gi, (_m, num, unit) => `${num} °${unit.toUpperCase()}`);
    return out;
  }

  function applyAutoPunctuation(text, isFinal) {
    if (!text) return '';
    let out = text.replace(/\s+/g, ' ').trim();
    if (!out) return '';

    for (const [re, sym] of SPOKEN_PUNCT) {
      out = out.replace(re, sym);
    }

    // Remove stray space before punctuation
    out = out.replace(/\s+([,.;:!?])/g, '$1');
    // Ensure space after punctuation when followed by word char
    out = out.replace(/([,.;:!?])([A-Za-z])/g, '$1 $2');

    // Standalone lowercase "i" -> "I"
    out = out.replace(/\bi\b/g, 'I');
    out = out.replace(/\bi('m|'ve|'ll|'d)\b/g, 'I$1');

    // Capitalize first letter and letters after sentence endings
    out = out.charAt(0).toUpperCase() + out.slice(1);
    out = out.replace(/([.!?]\s+)([a-z])/g, (_m, p1, p2) => p1 + p2.toUpperCase());

    if (isFinal && !/[.!?]$/.test(out)) {
      const wordCount = out.split(/\s+/).filter(Boolean).length;
      if (QUESTION_STARTERS.test(out) && wordCount >= 3) {
        out += '?';
      } else if (wordCount >= 2) {
        out += '.';
      }
    }
    return out;
  }

  function processUtterance(rawText, options) {
    const opts = options || {};
    let out = String(rawText || '').trim();
    if (!out) return '';
    if (opts.autoPunctuate) {
      out = applyAutoPunctuation(out, Boolean(opts.isFinal));
    }
    if (opts.medicalTerms) {
      out = applyMedicalTerms(out, opts.vocabulary || DEFAULT_VOCABULARY);
    }
    return out.replace(/[ \t]+/g, ' ').trim();
  }

  function formatTranscriptSegments(segments, options) {
    if (!Array.isArray(segments)) return [];
    const opts = options || {};
    return segments.map((seg) => ({
      ...seg,
      text: processUtterance(seg.text, {
        isFinal: true,
        autoPunctuate: opts.autoPunctuate !== false,
        medicalTerms: opts.medicalTerms !== false,
        vocabulary: opts.vocabulary || DEFAULT_VOCABULARY
      })
    }));
  }

  function countWords(textOrSegments) {
    if (Array.isArray(textOrSegments)) {
      const combined = textOrSegments.map((s) => s.text || '').join(' ');
      return countWords(combined);
    }
    const clean = String(textOrSegments || '').trim();
    if (!clean) return 0;
    return clean.split(/\s+/).filter(Boolean).length;
  }

  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
  }

  function formatShortTime(epochMs) {
    const d = new Date(epochMs || Date.now());
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  function formatSessionDate(epochMs) {
    const d = new Date(epochMs || Date.now());
    const datePart = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `${datePart} · ${timePart}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function sanitizeFilename(name) {
    const clean = String(name || 'Unnamed_Patient')
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 60);
    return clean || 'Unnamed_Patient';
  }

  function buildExportFilename(session, ext) {
    const name = sanitizeFilename(session && session.patientName ? session.patientName : 'Patient');
    const d = new Date((session && session.createdAt) || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `MedScribe_${name}_${y}-${m}-${day}.${ext}`;
  }

  function createUUID() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  global.MedScribeText = {
    DEFAULT_VOCABULARY,
    escapeHtml,
    applyMedicalTerms,
    applyAutoPunctuation,
    processUtterance,
    formatTranscriptSegments,
    countWords,
    formatDuration,
    formatShortTime,
    formatSessionDate,
    formatBytes,
    sanitizeFilename,
    buildExportFilename,
    createUUID
  };
})(window);
