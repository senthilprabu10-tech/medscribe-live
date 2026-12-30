/* =====================================================================
   MedScribe Live — Clinical Note Templates, Macros & Smart Summarizer
   Includes zero-key local clinical parser + optional Gemini / OpenAI API.
   ===================================================================== */
(function (global) {
  'use strict';

  const TEMPLATES = {
    soap: {
      id: 'soap',
      name: 'SOAP Note',
      sections: [
        { id: 'subjective', label: 'Subjective', helper: 'Chief complaint, HPI, onset/duration/severity, pertinent positives/negatives, ROS.' },
        { id: 'objective', label: 'Objective', helper: 'Vital signs, physical examination findings, lab or imaging results mentioned.' },
        { id: 'assessment', label: 'Assessment', helper: 'Primary diagnosis, differential diagnoses, clinical impression, risk status.' },
        { id: 'plan', label: 'Plan', helper: 'Medications, dosages, investigations/labs, patient education, red flags, follow-up.' }
      ]
    },
    hp: {
      id: 'hp',
      name: 'H&P Note',
      sections: [
        { id: 'chief_complaint', label: 'Chief Complaint & HPI', helper: 'Reason for visit, timeline, aggravating/relieving factors, severity.' },
        { id: 'history', label: 'PMH / Meds / Allergies', helper: 'Past medical history, surgical history, current medications, NKDA/allergies.' },
        { id: 'exam', label: 'Exam & Vitals', helper: 'Vital signs and focused physical examination findings.' },
        { id: 'assessment_plan', label: 'Assessment & Plan', helper: 'Clinical impression, orders, prescriptions, and follow-up plan.' }
      ]
    },
    progress: {
      id: 'progress',
      name: 'Follow-Up / Progress',
      sections: [
        { id: 'interval', label: 'Interval History', helper: 'Response to treatment, medication adherence, new or ongoing symptoms.' },
        { id: 'vitals_exam', label: 'Vitals & Exam', helper: 'Current vital signs, weight/glucose logs, focused examination.' },
        { id: 'status', label: 'Assessment / Status', helper: 'Condition stable, improving, worsening; lab trends.' },
        { id: 'next_steps', label: 'Next Steps', helper: 'Dose adjustments, refills, repeat labs, next follow-up date.' }
      ]
    },
    discharge: {
      id: 'discharge',
      name: 'Discharge Summary',
      sections: [
        { id: 'diagnosis', label: 'Diagnoses', helper: 'Admission and discharge diagnoses.' },
        { id: 'course', label: 'Clinical Course', helper: 'Brief summary of presentation, findings, and treatment given.' },
        { id: 'discharge_meds', label: 'Discharge Medications', helper: 'New, continued, and stopped medications with doses.' },
        { id: 'instructions', label: 'Return Precautions & Follow-Up', helper: 'Home care advice, warning signs to return, follow-up schedule.' }
      ]
    },
    referral: {
      id: 'referral',
      name: 'Referral Letter',
      sections: [
        { id: 'reason', label: 'Reason for Referral', helper: 'Specialty requested, clinical question, urgency.' },
        { id: 'summary', label: 'Clinical Summary', helper: 'Key history, exam findings, and relevant comorbidities.' },
        { id: 'workup', label: 'Workup & Current Meds', helper: 'Tests completed, treatments tried, allergies, active medications.' },
        { id: 'request', label: 'Requested Action', helper: 'Evaluation, procedure, or co-management requested.' }
      ]
    }
  };

  const MACROS = {
    vitals: {
      label: '+ Vitals',
      text: 'Vitals: BP ___/___ mmHg | HR ___ bpm | Temp ___ °F | RR ___ /min | SpO2 ___%'
    },
    nkda: {
      label: '+ NKDA',
      text: 'Allergies: NKDA (No Known Drug Allergies).'
    },
    ros_neg: {
      label: '+ ROS Neg',
      text: 'ROS: Negative for fever, chills, chest pain, shortness of breath, nausea, vomiting, or rash unless noted above.'
    },
    normal_exam: {
      label: '+ Normal Exam',
      text: 'Physical Exam: Alert, oriented, in no acute distress. Heart RRR, no murmurs. Lungs clear to auscultation bilaterally. Abdomen soft, non-tender, non-distended.'
    },
    followup_2wk: {
      label: '+ Follow-Up 2wk',
      text: 'Follow-Up: Review in 2 weeks (or earlier if symptoms worsen, high fever, breathlessness, or new red-flag symptoms develop).'
    }
  };

  function emptySections(templateId) {
    const tpl = TEMPLATES[templateId] || TEMPLATES.soap;
    const obj = {};
    for (const s of tpl.sections) obj[s.id] = '';
    return obj;
  }

  /* ---------------------------------------------------------------------
     Local Rule-Based Clinical Extractor (zero API key, never fabricates)
     --------------------------------------------------------------------- */
  const RX_VITALS = /\b(bp|blood pressure|hr|heart rate|pulse|temp|temperature|fever of|spo2|oxygen|saturation|rr|respiratory rate|weight|wt|bmi|sugar|glucose|rbs|fbs|ppbs|hba1c)\b|\b\d{2,3}\s*\/\s*\d{2,3}\b|\b\d{2,3}\s*%\b|\b\d{2,3}\.\d\s*(f|c|°f|°c)\b/i;
  const RX_ALLERGY = /\b(allerg|nkda|no known drug allerg|reaction to)\b/i;
  const RX_EXAM = /\b(exam|examination|auscultat|lungs|chest is clear|chest clear|heart sounds|murmur|abdomen|soft|non[- ]?tender|tender|edema|swelling on exam|throat|tonsil|erythema|alert|oriented|no distress|distended|wheez|crackles|rales|rhythm|o\/e)\b/i;
  const RX_ASSESS = /\b(diagnos|likely|probable|probably|suggests|consistent with|suspect|rule out|impression|assessment|appears to be|working diagnosis|gastritis|migraine|infection|viral|bacterial|bronchitis|pneumonia|asthma|uti|hypertension|diabetes|anemia|vertigo|allergic rhinitis|sinusitis|reflux|gerd|flu|dengue|typhoid)\b/i;
  const RX_PLAN = /\b(prescrib|will give|will start|start|stop|discontinue|continue|switch to|increase|decrease|adjust|advise|recommend|once daily|twice daily|three times|every \d+ hours|\bod\b|\bbd\b|\btid\b|\bqid\b|\bsos\b|\bprn\b|before food|after food|order|blood test|lab|cbc|ecg|ekg|x-ray|xray|ultrasound|scan|mri|ct|follow[- ]?up|review in|come back|return if|if symptoms worsen|rest|hydrate|hydration|warm fluids|fluids|diet|avoid|refer)\b/i;
  const RX_PAST_SELF_REPORT = /\b(i took|took one|took a|i had|have had|been having|last night|yesterday|ago)\b/i;
  const RX_HISTORY = /\b(history of|known case|since \d|for \d+ (year|month)|diabetic|hypertensive|asthmatic|thyroid|surgery|previous|currently taking|on medication)\b/i;
  const RX_SUBJECTIVE = /\b(complain|pain|ache|fever|cough|cold|sore throat|headache|nausea|vomit|diarrhea|loose motion|constipat|dizzy|dizziness|giddiness|breathless|shortness of breath|dyspnea|fatigue|weakness|tired|rash|itch|burning|chest|stomach|back|joint|sleep|appetite|started|days ago|weeks ago|months ago|hours ago|yesterday|worse|better|severity|mild|moderate|severe|feel|feeling)\b/i;

  function splitSentences(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);
  }

  function dedupe(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      const k = item.toLowerCase().trim();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item.trim());
    }
    return out;
  }

  function summarizeLocal(session, labels) {
    const segs = (session && session.segments) || [];
    const micName = (labels && labels.mic) || 'Microphone';
    const sysName = (labels && labels.system) || 'System Audio';
    const templateId = (session && session.templateId) || 'soap';

    const buckets = {
      subjective: [],
      history: [],
      vitals: [],
      allergies: [],
      exam: [],
      assessment: [],
      plan: []
    };

    for (const seg of segs) {
      const srcTag = seg.source === 'system' ? sysName : micName;
      const sentences = splitSentences(seg.text);
      for (const s of sentences) {
        let matched = false;
        if (RX_ALLERGY.test(s)) { buckets.allergies.push(s); matched = true; }
        if (RX_VITALS.test(s)) { buckets.vitals.push(s); matched = true; }
        if (RX_PLAN.test(s) && !(seg.source === 'system' && RX_PAST_SELF_REPORT.test(s))) { buckets.plan.push(s); matched = true; }
        if (RX_ASSESS.test(s)) { buckets.assessment.push(s); matched = true; }
        if (RX_EXAM.test(s)) { buckets.exam.push(s); matched = true; }
        if (RX_HISTORY.test(s)) { buckets.history.push(s); matched = true; }
        if (RX_SUBJECTIVE.test(s) || !matched) {
          if (seg.source === 'system') buckets.subjective.push(`[${srcTag}] ${s}`);
          else if (!matched) buckets.subjective.push(s);
          else if (!RX_PLAN.test(s) && !RX_EXAM.test(s) && !RX_VITALS.test(s) && !RX_ASSESS.test(s)) buckets.subjective.push(s);
        }
      }
    }

    const subj = dedupe(buckets.subjective);
    const hist = dedupe(buckets.history);
    const vitals = dedupe(buckets.vitals);
    const allergies = dedupe(buckets.allergies);
    const exam = dedupe(buckets.exam);
    const assess = dedupe(buckets.assessment);
    const plan = dedupe(buckets.plan);

    const fmtBullets = (list, fallback) => list.length ? list.map((x) => `• ${x}`).join('\n') : fallback;

    const soapSubjective = [
      subj.length ? `Symptoms & History:\n${fmtBullets(subj, '')}` : '',
      hist.length ? `Relevant History / Context:\n${fmtBullets(hist, '')}` : '',
      allergies.length ? `Allergies:\n${fmtBullets(allergies, '')}` : ''
    ].filter(Boolean).join('\n\n') || '(No clear subjective complaints detected yet — review transcript or add manually.)';

    const soapObjective = [
      vitals.length ? `Vitals / Measurements Mentioned:\n${fmtBullets(vitals, '')}` : '',
      exam.length ? `Examination Findings:\n${fmtBullets(exam, '')}` : ''
    ].filter(Boolean).join('\n\n') || '(No vitals or exam findings mentioned in transcript — click + Vitals or + Normal Exam, or enter manually.)';

    const soapAssessment = fmtBullets(
      assess,
      '(No explicit diagnosis stated in transcript — enter clinical impression manually.)'
    );

    const soapPlan = fmtBullets(
      plan,
      '(No medications, tests, or follow-up instructions detected — add manually or click + Follow-Up 2wk.)'
    );

    if (templateId === 'soap') {
      return {
        subjective: soapSubjective,
        objective: soapObjective,
        assessment: soapAssessment,
        plan: soapPlan
      };
    }

    if (templateId === 'hp') {
      return {
        chief_complaint: fmtBullets(subj, '(Enter chief complaint and HPI.)'),
        history: [
          hist.length ? fmtBullets(hist, '') : '',
          allergies.length ? `Allergies:\n${fmtBullets(allergies, '')}` : ''
        ].filter(Boolean).join('\n\n') || '(Enter PMH, current medications, and allergies.)',
        exam: soapObjective,
        assessment_plan: `Assessment:\n${soapAssessment}\n\nPlan:\n${soapPlan}`
      };
    }

    if (templateId === 'progress') {
      return {
        interval: fmtBullets(subj, '(Summarize interval history & adherence.)'),
        vitals_exam: soapObjective,
        status: soapAssessment,
        next_steps: soapPlan
      };
    }

    if (templateId === 'discharge') {
      return {
        diagnosis: soapAssessment,
        course: fmtBullets(dedupe([...subj, ...exam]), '(Summarize clinical course.)'),
        discharge_meds: fmtBullets(plan.filter((p) => /tab|cap|mg|mcg|syrup|inhaler|start|continue|stop|prescrib|daily|\bod\b|\bbd\b|\btid\b/i.test(p)), soapPlan),
        instructions: fmtBullets(plan.filter((p) => /follow|review|return|rest|hydrat|diet|avoid|emergenc|red flag/i.test(p)), '(Add return precautions and follow-up date.)')
      };
    }

    // referral
    return {
      reason: fmtBullets(assess.length ? assess : subj.slice(0, 3), '(State reason for referral & urgency.)'),
      summary: [soapSubjective, soapObjective].filter(Boolean).join('\n\n'),
      workup: [
        hist.length ? `History / Meds:\n${fmtBullets(hist, '')}` : '',
        allergies.length ? `Allergies:\n${fmtBullets(allergies, '')}` : '',
        plan.length ? `Current Plan / Workup:\n${fmtBullets(plan, '')}` : ''
      ].filter(Boolean).join('\n\n') || '(Add workup and active medications.)',
      request: '(Specify requested evaluation, test, or co-management.)'
    };
  }

  /* ---------------------------------------------------------------------
     Optional AI Summarizers (Gemini / OpenAI) — falls back gracefully
     --------------------------------------------------------------------- */
  function buildTranscriptForPrompt(session, labels) {
    const micName = (labels && labels.mic) || 'Microphone';
    const sysName = (labels && labels.system) || 'System Audio';
    return (session.segments || [])
      .map((s) => `[${s.source === 'system' ? sysName : micName}] ${s.text}`)
      .join('\n');
  }

  function buildSystemPrompt(templateDef) {
    const keys = templateDef.sections.map((s) => `"${s.id}": "${s.label} — ${s.helper}"`).join(',\n  ');
    return (
      `You are an accurate clinical medical scribe. Convert the consultation transcript into a concise, structured ${templateDef.name}. ` +
      `Rules: ONLY include facts explicitly stated in the transcript; NEVER invent vitals, exam findings, diagnoses, or dosages. ` +
      `If a section has no information in the transcript, write "(Not discussed)". Use clean bullet points with "• ".\n` +
      `Return strictly valid JSON with these exact keys:\n{\n  ${keys}\n}`
    );
  }

  function parseJsonResponse(rawText) {
    const trimmed = String(rawText || '').trim();
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const jsonStr = fenced ? fenced[1].trim() : trimmed;
    const start = jsonStr.indexOf('{');
    const end = jsonStr.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(jsonStr.slice(start, end + 1));
    }
    return JSON.parse(jsonStr);
  }

  async function summarizeWithGemini(session, labels, apiKey) {
    const tpl = TEMPLATES[session.templateId] || TEMPLATES.soap;
    const prompt = `${buildSystemPrompt(tpl)}\n\nPatient: ${session.patientName || 'Unnamed'}\n\nTranscript:\n${buildTranscriptForPrompt(session, labels)}`;
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
      })
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Gemini API error (${res.status}): ${errBody.slice(0, 140)}`);
    }
    const data = await res.json();
    const text = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
    if (!text) throw new Error('Empty response from Gemini API.');
    return parseJsonResponse(text);
  }

  async function summarizeWithOpenAI(session, labels, apiKey) {
    const tpl = TEMPLATES[session.templateId] || TEMPLATES.soap;
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: buildSystemPrompt(tpl) },
          { role: 'user', content: `Patient: ${session.patientName || 'Unnamed'}\n\nTranscript:\n${buildTranscriptForPrompt(session, labels)}` }
        ]
      })
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`OpenAI API error (${res.status}): ${errBody.slice(0, 140)}`);
    }
    const data = await res.json();
    const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) throw new Error('Empty response from OpenAI API.');
    return parseJsonResponse(text);
  }

  async function summarize(session, options) {
    const opts = options || {};
    const labels = { mic: opts.micLabel || 'Microphone', system: opts.sysLabel || 'System Audio' };
    const segs = (session && session.segments) || [];
    if (!segs.length) {
      throw new Error('No transcript recorded yet. Please speak or record first.');
    }

    const mode = opts.summarizerMode || 'local';
    const apiKey = (opts.aiApiKey || '').trim();
    const tpl = TEMPLATES[session.templateId] || TEMPLATES.soap;

    if (mode === 'gemini' && apiKey) {
      const parsed = await summarizeWithGemini(session, labels, apiKey);
      const clean = emptySections(tpl.id);
      for (const s of tpl.sections) clean[s.id] = typeof parsed[s.id] === 'string' ? parsed[s.id].trim() : '';
      return { sections: clean, engine: 'Gemini AI' };
    }

    if (mode === 'openai' && apiKey) {
      const parsed = await summarizeWithOpenAI(session, labels, apiKey);
      const clean = emptySections(tpl.id);
      for (const s of tpl.sections) clean[s.id] = typeof parsed[s.id] === 'string' ? parsed[s.id].trim() : '';
      return { sections: clean, engine: 'OpenAI' };
    }

    return {
      sections: summarizeLocal(session, labels),
      engine: 'Offline Clinical Parser'
    };
  }

  global.MedScribeSummarizer = {
    TEMPLATES,
    MACROS,
    emptySections,
    summarizeLocal,
    summarize
  };
})(window);
