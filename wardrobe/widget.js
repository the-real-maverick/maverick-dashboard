/* Maverick × Stylist — Today's Outfit Widget
   Loads wardrobe data from /wardrobe/*.json and runs the same recommender
   engine that powers stylist.wrought.dev. Single tile output bound to
   #stylist-outfit-name, #stylist-outfit-slots, #stylist-score, #stylist-context-label.
   To sync wardrobe changes from Stylist: copy the 4 JSON files into /wardrobe/. */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Context defaults — derived from current time / day-of-week
  // ---------------------------------------------------------------------------
  function getDefaultContext() {
    const now = new Date();
    const day = now.getDay(); // 0 Sun, 6 Sat
    const hour = now.getHours();
    const isWeekend = day === 0 || day === 6;
    let context = 'office';
    if (isWeekend) context = 'casual';
    else if (hour < 7 || hour >= 19) context = 'casual';
    else if (hour >= 7 && hour < 18) context = 'office';
    return { context: context, temp: 70, eyewear: 'contacts' };
  }

  // ---------------------------------------------------------------------------
  // Rule Engine — port of stylist/shared/engine/rules.js
  // ---------------------------------------------------------------------------
  const BLOCKED_STATUSES = ['at-tailor', 'out-of-rotation', 'oos'];
  const LIGHT_FOOTWEAR_IDS = new Set([
    'jack-spade-chukka', 'hrs-leopard-loafers',
    'cole-haan-somerset-venetian', 'birkenstock-boston', 'palazzo-mule'
  ]);

  function outfitItemIds(outfit) {
    return ['top', 'bottom', 'footwear', 'outerwear', 'eyewear']
      .map(slot => outfit[slot]).filter(Boolean);
  }

  function statusBlockReason(item) {
    const labels = { 'at-tailor': 'at tailor', 'out-of-rotation': 'out of rotation', 'oos': 'out of stock' };
    return { ruleId: 'item-status', scope: 'item-status',
      message: item.name + ' is ' + (labels[item.status] || item.status) + ' — not deployable' };
  }

  function validateOutfit(outfit, itemsById, rules, context) {
    const blockReasons = [];
    const warnings = [];
    let penaltyTotal = 0;
    const itemIds = outfitItemIds(outfit);
    const items = itemIds.map(id => itemsById[id]).filter(Boolean);

    // 1. Item status
    for (const item of items) {
      if (BLOCKED_STATUSES.includes(item.status)) blockReasons.push(statusBlockReason(item));
    }
    if (blockReasons.length > 0) return { hardBlocked: true, blockReasons, warnings, penaltyTotal };

    // 2. Hard pairing rules
    for (const rule of rules) {
      if (rule.type !== 'hard' || rule.scope !== 'pairing') continue;
      if (rule.condition.items.every(id => itemIds.includes(id))) {
        blockReasons.push({ ruleId: rule.id, scope: 'pairing', message: rule.rationale });
      }
    }
    if (blockReasons.length > 0) return { hardBlocked: true, blockReasons, warnings, penaltyTotal };

    // 3-5. Per-item hard rules: context, temperature, eyewear
    for (const rule of rules) {
      if (rule.type !== 'hard') continue;
      const id = rule.condition.item;
      if (!id || !itemIds.includes(id)) continue;
      if (rule.scope === 'context' && rule.condition.context && rule.condition.context.includes(context.context)) {
        blockReasons.push({ ruleId: rule.id, scope: 'context', message: rule.rationale });
      }
      if (rule.scope === 'temperature' && rule.condition.temp_below != null && context.temp < rule.condition.temp_below) {
        blockReasons.push({ ruleId: rule.id, scope: 'temperature',
          message: itemsById[id].name + ': requires ' + rule.condition.temp_below + '°F+ (current: ' + context.temp + '°F)' });
      }
      if (rule.scope === 'eyewear' && rule.condition.eyewear && context.eyewear === rule.condition.eyewear) {
        blockReasons.push({ ruleId: rule.id, scope: 'eyewear', message: rule.rationale });
      }
    }
    if (blockReasons.length > 0) return { hardBlocked: true, blockReasons, warnings, penaltyTotal };

    // 6. Soft register rules
    for (const rule of rules) {
      if (rule.type !== 'soft') continue;
      const id = rule.condition.item;
      if (!id || !itemIds.includes(id)) continue;
      if (rule.condition.context && rule.condition.context.includes(context.context)) {
        warnings.push({ ruleId: rule.id, message: rule.rationale });
        penaltyTotal += rule.penalty || 0;
      }
    }

    // 7. Caution / care rules
    for (const rule of rules) {
      if (rule.type !== 'caution') continue;
      if (rule.id === 'rule-rope-indigo-dye') {
        if (itemIds.includes('sgh-rope-indigo') && outfit.footwear && LIGHT_FOOTWEAR_IDS.has(outfit.footwear)) {
          warnings.push({ ruleId: rule.id, message: rule.rationale });
          penaltyTotal += rule.penalty || 0;
        }
      }
    }

    return { hardBlocked: false, blockReasons, warnings, penaltyTotal };
  }

  function validateAll(outfits, itemsById, rules, context) {
    return outfits.map(outfit => {
      const r = validateOutfit(outfit, itemsById, rules, context);
      return Object.assign({}, outfit, {
        hardBlocked: r.hardBlocked,
        blockReasons: r.blockReasons,
        warnings: r.warnings,
        penaltyTotal: r.penaltyTotal
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Scorer — port of stylist/shared/engine/scorer.js
  // ---------------------------------------------------------------------------
  const APPROVAL_THRESHOLD = 7.0;
  const DIMENSION_KEYS = [
    'silhouette', 'proportion', 'register_fit', 'occasion_fit',
    'material_coherence', 'footwear_choice', 'outerwear_logic',
    'eyewear_accessory', 'originality', 'practicality'
  ];
  const REGISTER_ORDER = ['wfh', 'casual', 'creative', 'office', 'vp', 'evening'];
  const OCCASION_MAP = {
    wfh: ['wfh'], casual: ['casual', 'wfh'],
    creative: ['creative', 'casual', 'office'],
    office: ['office', 'client'], vp: ['vp', 'office'], evening: ['evening']
  };

  function adjustDimensions(outfit, context) {
    const dims = Object.assign({}, outfit.dimensions);
    const o = REGISTER_ORDER.indexOf(outfit.register);
    const c = REGISTER_ORDER.indexOf(context.context);
    if (o >= 0 && c >= 0) {
      const delta = Math.abs(o - c);
      if (delta === 0) dims.register_fit = Math.min(10, dims.register_fit + 1);
      else if (delta === 2) dims.register_fit = Math.max(0, dims.register_fit - 1.5);
      else if (delta > 2) dims.register_fit = Math.max(0, dims.register_fit - 3);
    }
    const valid = OCCASION_MAP[outfit.occasion] || [];
    if (valid.includes(context.context)) dims.occasion_fit = Math.min(10, dims.occasion_fit + 0.5);
    else dims.occasion_fit = Math.max(0, dims.occasion_fit - 2);
    return dims;
  }

  function scoreStylist(outfit, stylist, context, penalty) {
    const dims = adjustDimensions(outfit, context);
    let total = 0;
    for (const k of DIMENSION_KEYS) {
      const score = dims[k] != null ? dims[k] : 5;
      const weight = stylist.weights[k] != null ? stylist.weights[k] : 0;
      total += score * weight;
    }
    total = Math.max(0, Math.min(10, total - (penalty || 0)));
    return parseFloat(total.toFixed(2));
  }

  function scoreOutfit(outfit, stylists, context) {
    const active = stylists.filter(s => s.active);
    if (active.length === 0) return 0;
    const penalty = outfit.penaltyTotal || 0;
    let weightedSum = 0, weightSum = 0;
    for (const s of active) {
      const score = scoreStylist(outfit, s, context, penalty);
      const contrib = s.contribution_weight != null ? s.contribution_weight : 1.0;
      weightedSum += score * contrib;
      weightSum += contrib;
    }
    return weightSum > 0 ? parseFloat((weightedSum / weightSum).toFixed(2)) : 0;
  }

  function scoreAll(outfits, stylists, context) {
    return outfits.map(outfit => {
      if (outfit.hardBlocked) return Object.assign({}, outfit, { panel_score: null });
      return Object.assign({}, outfit, { panel_score: scoreOutfit(outfit, stylists, context) });
    });
  }

  // ---------------------------------------------------------------------------
  // Recommender — port of stylist/shared/engine/recommender.js
  // ---------------------------------------------------------------------------
  function recommend(outfits, itemsById, rules, stylists, context) {
    const validated = validateAll(outfits, itemsById, rules, context);
    const scored = scoreAll(validated, stylists, context);
    const filtered = scored.filter(o => !o.hardBlocked && !o.archived);
    filtered.sort((a, b) => (b.panel_score || 0) - (a.panel_score || 0));
    // Daily rotation among top 3: featured outfit cycles through the highest-
    // scoring deployable picks based on day-of-year. Variety without quality loss.
    const top3 = filtered.slice(0, 3);
    const day = new Date();
    const start = new Date(day.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((day - start) / 86400000);
    const featured = top3.length > 0 ? top3[dayOfYear % top3.length] : null;
    return { top: featured, deployableCount: filtered.length };
  }

  // ---------------------------------------------------------------------------
  // Renderer — populate the widget DOM
  // ---------------------------------------------------------------------------
  const SLOT_LABELS = {
    top: 'Top', bottom: 'Bottom', footwear: 'Footwear',
    outerwear: 'Outer', eyewear: 'Eyewear'
  };

  function renderEmpty(message) {
    const nameEl = document.getElementById('stylist-outfit-name');
    const slotsEl = document.getElementById('stylist-outfit-slots');
    const scoreEl = document.getElementById('stylist-score');
    if (nameEl) nameEl.textContent = '—';
    if (scoreEl) scoreEl.textContent = '—';
    if (slotsEl) {
      slotsEl.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'outfit-empty';
      empty.textContent = message;
      slotsEl.appendChild(empty);
    }
  }

  function renderOutfit(outfit, itemsById, context) {
    const nameEl = document.getElementById('stylist-outfit-name');
    const slotsEl = document.getElementById('stylist-outfit-slots');
    const scoreEl = document.getElementById('stylist-score');
    const ctxEl = document.getElementById('stylist-context-label');

    if (nameEl) nameEl.textContent = outfit.name;
    if (scoreEl) scoreEl.textContent = (outfit.panel_score || 0).toFixed(1);
    if (ctxEl) ctxEl.textContent = context.context + ' · ' + context.temp + '°';

    if (!slotsEl) return;
    slotsEl.innerHTML = '';
    const slots = ['top', 'bottom', 'footwear', 'outerwear', 'eyewear'];
    for (const slot of slots) {
      const itemId = outfit[slot];
      if (!itemId) continue;
      const item = itemsById[itemId];
      if (!item) continue;
      const row = document.createElement('div');
      row.className = 'outfit-slot';
      const label = document.createElement('span');
      label.className = 'slot-label';
      label.textContent = SLOT_LABELS[slot] || slot;
      const value = document.createElement('span');
      value.className = 'slot-value';
      value.textContent = item.name;
      row.appendChild(label);
      row.appendChild(value);
      slotsEl.appendChild(row);
    }
  }

  // ---------------------------------------------------------------------------
  // Bootstrap — fetch data and run
  // ---------------------------------------------------------------------------
  function fetchJSON(url) {
    return fetch(url, { credentials: 'same-origin' }).then(r => {
      if (!r.ok) throw new Error('Failed to load ' + url + ': ' + r.status);
      return r.json();
    });
  }

  function init() {
    Promise.all([
      fetchJSON('wardrobe/items.json'),
      fetchJSON('wardrobe/outfits.json'),
      fetchJSON('wardrobe/rules.json'),
      fetchJSON('wardrobe/stylists.json')
    ]).then(([items, outfits, rules, stylists]) => {
      const itemsById = {};
      for (const it of items) itemsById[it.id] = it;
      const context = getDefaultContext();
      const result = recommend(outfits, itemsById, rules, stylists, context);
      if (result.top) renderOutfit(result.top, itemsById, context);
      else renderEmpty('No deployable outfit for ' + context.context + ' today');
    }).catch(err => {
      console.warn('[wardrobe widget]', err);
      renderEmpty('Wardrobe data unavailable');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
