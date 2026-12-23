/* global window */
(function (global) {
  'use strict';

  function clip(value, max) {
    return String(value == null ? '' : value).trim().slice(0, max || 80);
  }

  function eyePower(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    return {
      sph: clip(src.sph, 12),
      cyl: clip(src.cyl, 12),
      axis: clip(src.axis, 8),
      add: clip(src.add, 12),
      va: clip(src.va, 16),
      pd: clip(src.pd, 12),
      bc: clip(src.bc, 12),
      dia: clip(src.dia, 12),
    };
  }

  function emptyProfile() {
    return {
      dateOfBirth: '',
      lastEyeExamDate: '',
      nextEyeExamDate: '',
      doctorName: '',
      clinicName: '',
      pd: '',
      notes: '',
      glasses: {
        od: eyePower(),
        os: eyePower(),
        lensType: '',
        lensMaterial: '',
        coating: '',
        frameBrand: '',
        frameModel: '',
        frameColor: '',
        frameSize: '',
        frameMaterial: '',
      },
      contactLenses: {
        od: eyePower(),
        os: eyePower(),
        brand: '',
        replacement: '',
        wearSchedule: '',
        solution: '',
      },
      history: [],
    };
  }

  function normalize(raw) {
    var base = emptyProfile();
    if (!raw || typeof raw !== 'object') return base;
    var g = raw.glasses || {};
    var c = raw.contactLenses || {};
    return {
      dateOfBirth: clip(raw.dateOfBirth, 20),
      lastEyeExamDate: clip(raw.lastEyeExamDate, 20),
      nextEyeExamDate: clip(raw.nextEyeExamDate, 20),
      doctorName: clip(raw.doctorName, 80),
      clinicName: clip(raw.clinicName, 80),
      pd: clip(raw.pd, 12),
      notes: clip(raw.notes, 500),
      glasses: {
        od: eyePower(g.od),
        os: eyePower(g.os),
        lensType: clip(g.lensType, 40),
        lensMaterial: clip(g.lensMaterial, 40),
        coating: clip(g.coating, 60),
        frameBrand: clip(g.frameBrand, 60),
        frameModel: clip(g.frameModel, 60),
        frameColor: clip(g.frameColor, 40),
        frameSize: clip(g.frameSize, 40),
        frameMaterial: clip(g.frameMaterial, 40),
      },
      contactLenses: {
        od: eyePower(c.od),
        os: eyePower(c.os),
        brand: clip(c.brand, 60),
        replacement: clip(c.replacement, 40),
        wearSchedule: clip(c.wearSchedule, 40),
        solution: clip(c.solution, 60),
      },
      history: Array.isArray(raw.history) ? raw.history.slice(0, 12) : [],
    };
  }

  function summary(profile) {
    var p = normalize(profile);
    var parts = [];
    if (p.glasses.od.sph || p.glasses.os.sph) {
      parts.push('Glasses OD ' + (p.glasses.od.sph || '—') + ' / OS ' + (p.glasses.os.sph || '—'));
    }
    if (p.glasses.frameBrand || p.glasses.frameModel) {
      parts.push([p.glasses.frameBrand, p.glasses.frameModel].filter(Boolean).join(' '));
    }
    if (p.contactLenses.od.sph || p.contactLenses.os.sph || p.contactLenses.brand) {
      parts.push(('CL ' + (p.contactLenses.brand || '') + ' OD ' + (p.contactLenses.od.sph || '—') + ' / OS ' + (p.contactLenses.os.sph || '—')).trim());
    }
    if (p.lastEyeExamDate) parts.push('Exam ' + p.lastEyeExamDate);
    return parts.join(' · ');
  }

  function field(id, label, value, type) {
    return (
      '<label>' +
      label +
      '<input id="' +
      id +
      '" type="' +
      (type || 'text') +
      '" value="' +
      String(value || '').replace(/"/g, '&quot;') +
      '" /></label>'
    );
  }

  function rxRow(prefix, eye, title, contacts) {
    return (
      '<div class="opt-rx-eye"><b>' +
      title +
      '</b>' +
      field(prefix + '-sph', 'SPH', eye.sph) +
      field(prefix + '-cyl', 'CYL', eye.cyl) +
      field(prefix + '-axis', 'AXIS', eye.axis) +
      field(prefix + '-add', 'ADD', eye.add) +
      (contacts ? field(prefix + '-bc', 'BC', eye.bc) + field(prefix + '-dia', 'DIA', eye.dia) : field(prefix + '-pd', 'PD', eye.pd)) +
      '</div>'
    );
  }

  function formHtml(profile) {
    var p = normalize(profile);
    return (
      '<div class="opt-profile-form">' +
      '<p class="opt-hint">Prescription, frame and contact-lens details. These show when the customer is searched.</p>' +
      '<div class="cust-form-grid">' +
      field('opt-dob', 'Date of birth', p.dateOfBirth, 'date') +
      field('opt-exam', 'Last eye exam', p.lastEyeExamDate, 'date') +
      field('opt-next-exam', 'Next eye exam', p.nextEyeExamDate, 'date') +
      field('opt-pd', 'PD (mm)', p.pd) +
      field('opt-doctor', 'Doctor / optometrist', p.doctorName) +
      field('opt-clinic', 'Clinic', p.clinicName) +
      '</div>' +
      '<h4>Frame / glasses</h4>' +
      rxRow('opt-g-od', p.glasses.od, 'Right eye (OD)') +
      rxRow('opt-g-os', p.glasses.os, 'Left eye (OS)') +
      '<div class="cust-form-grid">' +
      field('opt-lens-type', 'Lens type', p.glasses.lensType) +
      field('opt-lens-material', 'Lens material', p.glasses.lensMaterial) +
      field('opt-coating', 'Coating', p.glasses.coating) +
      field('opt-frame-brand', 'Frame brand', p.glasses.frameBrand) +
      field('opt-frame-model', 'Frame model', p.glasses.frameModel) +
      field('opt-frame-color', 'Frame color', p.glasses.frameColor) +
      field('opt-frame-size', 'Frame size', p.glasses.frameSize) +
      field('opt-frame-material', 'Frame material', p.glasses.frameMaterial) +
      '</div>' +
      '<h4>Contact lenses</h4>' +
      rxRow('opt-c-od', p.contactLenses.od, 'Right eye (OD)', true) +
      rxRow('opt-c-os', p.contactLenses.os, 'Left eye (OS)', true) +
      '<div class="cust-form-grid">' +
      field('opt-cl-brand', 'Contact lens brand', p.contactLenses.brand) +
      field('opt-cl-repl', 'Replacement', p.contactLenses.replacement) +
      field('opt-cl-wear', 'Wear schedule', p.contactLenses.wearSchedule) +
      field('opt-cl-solution', 'Solution', p.contactLenses.solution) +
      '</div>' +
      '<label class="span2">Optical notes<textarea id="opt-notes" rows="2">' +
      String(p.notes || '').replace(/</g, '&lt;') +
      '</textarea></label>' +
      '</div>'
    );
  }

  function readEye(root, prefix, contacts) {
    var val = function (suffix) {
      var el = root.querySelector('#' + prefix + '-' + suffix);
      return el ? String(el.value || '').trim() : '';
    };
    return {
      sph: val('sph'),
      cyl: val('cyl'),
      axis: val('axis'),
      add: val('add'),
      pd: contacts ? '' : val('pd'),
      bc: contacts ? val('bc') : '',
      dia: contacts ? val('dia') : '',
      va: '',
    };
  }

  function readForm(root) {
    var val = function (id) {
      var el = root.querySelector('#' + id);
      return el ? String(el.value || '').trim() : '';
    };
    return normalize({
      dateOfBirth: val('opt-dob'),
      lastEyeExamDate: val('opt-exam'),
      nextEyeExamDate: val('opt-next-exam'),
      doctorName: val('opt-doctor'),
      clinicName: val('opt-clinic'),
      pd: val('opt-pd'),
      notes: val('opt-notes'),
      glasses: {
        od: readEye(root, 'opt-g-od'),
        os: readEye(root, 'opt-g-os'),
        lensType: val('opt-lens-type'),
        lensMaterial: val('opt-lens-material'),
        coating: val('opt-coating'),
        frameBrand: val('opt-frame-brand'),
        frameModel: val('opt-frame-model'),
        frameColor: val('opt-frame-color'),
        frameSize: val('opt-frame-size'),
        frameMaterial: val('opt-frame-material'),
      },
      contactLenses: {
        od: readEye(root, 'opt-c-od', true),
        os: readEye(root, 'opt-c-os', true),
        brand: val('opt-cl-brand'),
        replacement: val('opt-cl-repl'),
        wearSchedule: val('opt-cl-wear'),
        solution: val('opt-cl-solution'),
      },
    });
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function dash(value) {
    var text = String(value == null ? '' : value).trim();
    return text ? esc(text) : '—';
  }

  function rxTableHtml(od, os, contacts) {
    var cols = contacts
      ? [['sph', 'SPH', 'Sphere'], ['cyl', 'CYL', 'Cylinder'], ['axis', 'AXIS', 'Axis'], ['add', 'ADD', 'Addition'], ['bc', 'BC', 'Base curve'], ['dia', 'DIA', 'Diameter']]
      : [['sph', 'SPH', 'Sphere'], ['cyl', 'CYL', 'Cylinder'], ['axis', 'AXIS', 'Axis'], ['add', 'ADD', 'Addition'], ['pd', 'PD', 'Pupil dist.'], ['va', 'VA', 'Vision']];
    var head = '<tr><th>Eye</th>' + cols.map(function (col) {
      return '<th><b>' + col[1] + '</b><small>' + col[2] + '</small></th>';
    }).join('') + '</tr>';
    var row = function (code, label, eye, tone) {
      return (
        '<tr class="opt-rx-' + tone + '"><td><div class="opt-eye-cell"><span class="opt-eye-pill ' + tone + '">' + code + '</span><em>' + label + '</em></div></td>' +
        cols.map(function (col) {
          var raw = eye && eye[col[0]];
          var empty = !String(raw == null ? '' : raw).trim();
          return '<td class="' + (empty ? 'is-empty' : '') + '">' + dash(raw) + '</td>';
        }).join('') +
        '</tr>'
      );
    };
    return (
      '<div class="opt-rx-wrap"><table class="opt-rx-table"><thead>' +
      head +
      '</thead><tbody>' +
      row('OD', 'Right eye', od, 'od') +
      row('OS', 'Left eye', os, 'os') +
      '</tbody></table></div>'
    );
  }

  function metaHtml(label, value) {
    return '<div class="opt-meta-item"><span>' + label + '</span><b>' + dash(value) + '</b></div>';
  }

  function specCard(title, items) {
    return (
      '<div class="opt-spec-card"><h6>' + title + '</h6><div class="opt-meta-grid compact">' +
      items.map(function (item) { return metaHtml(item[0], item[1]); }).join('') +
      '</div></div>'
    );
  }

  function detailHtml(profile) {
    var p = normalize(profile);
    var g = p.glasses;
    var c = p.contactLenses;
    var history = Array.isArray(p.history) ? p.history : [];
    return (
      '<div class="opt-detail">' +
      '<section class="opt-section">' +
      '<div class="opt-section-head"><h4>Exam information</h4><p>Patient visit, doctor and PD</p></div>' +
      '<div class="opt-meta-grid">' +
      metaHtml('Date of birth', p.dateOfBirth) +
      metaHtml('Last exam', p.lastEyeExamDate) +
      metaHtml('Next exam', p.nextEyeExamDate) +
      metaHtml('Doctor / optometrist', p.doctorName) +
      metaHtml('Clinic', p.clinicName) +
      metaHtml('PD (mm)', p.pd) +
      '</div></section>' +
      '<section class="opt-section">' +
      '<div class="opt-section-head"><h4>Glasses prescription</h4><p>Right eye OD and left eye OS powers</p></div>' +
      rxTableHtml(g.od, g.os) +
      '<div class="opt-spec-row">' +
      specCard('Lens', [['Type', g.lensType], ['Material', g.lensMaterial], ['Coating', g.coating]]) +
      specCard('Frame', [['Brand', g.frameBrand], ['Model', g.frameModel], ['Color', g.frameColor], ['Size', g.frameSize], ['Material', g.frameMaterial]]) +
      '</div></section>' +
      '<section class="opt-section">' +
      '<div class="opt-section-head"><h4>Contact lens prescription</h4><p>Right eye OD and left eye OS contact powers</p></div>' +
      rxTableHtml(c.od, c.os, true) +
      specCard('Contact lens details', [['Brand', c.brand], ['Replacement', c.replacement], ['Wear schedule', c.wearSchedule], ['Solution', c.solution]]) +
      '</section>' +
      (p.notes
        ? '<section class="opt-section"><div class="opt-section-head"><h4>Optical notes</h4></div><p class="opt-notes">' + esc(p.notes) + '</p></section>'
        : '') +
      (history.length
        ? '<section class="opt-section"><div class="opt-section-head"><h4>Previous prescriptions</h4></div><ul class="opt-history">' +
          history
            .slice(0, 8)
            .map(function (entry) {
              var when = entry && entry.savedAt ? new Date(entry.savedAt).toLocaleDateString() : 'Earlier';
              var god = entry && entry.glasses && entry.glasses.od ? entry.glasses.od.sph : '';
              var gos = entry && entry.glasses && entry.glasses.os ? entry.glasses.os.sph : '';
              return '<li>' + esc(when) + ' · Glasses OD ' + dash(god) + ' / OS ' + dash(gos) + '</li>';
            })
            .join('') +
          '</ul></section>'
        : '') +
      '</div>'
    );
  }

  global.OpticalProfile = {
    empty: emptyProfile,
    normalize: normalize,
    summary: summary,
    formHtml: formHtml,
    readForm: readForm,
    detailHtml: detailHtml,
  };
})(window);
