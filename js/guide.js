// Phase guide: what happens in each phase, how it may feel, and general
// movement and nutrition ideas. General wellness information, not medical advice.

import { esc } from './ui.js';

export const GUIDE = [
  {
    key: 'menstrual',
    name: 'Period',
    color: 'period',
    happening: 'Estrogen and progesterone are at their lowest, and the uterine lining sheds. Day 1 of bleeding is day 1 of the cycle.',
    feel: 'Energy is often lowest in the first couple of days. Cramps, lower back pain, tiredness and headaches are common, and usually ease as the period goes on.',
    move: {
      text: 'Workouts may feel harder than usual, and that\'s normal. Let how you feel set the pace: there\'s no need to chase personal bests this week.',
      focus: ['Walking, yoga, stretching and mobility', 'Easy cardio, which can help ease cramps', 'Strength training is fine if you feel up to it: lighter weights or fewer sets'],
    },
    eat: {
      text: 'Your body loses iron with bleeding, so this is the time to top it up.',
      items: [
        ['Iron', 'red meat, lentils, beans, spinach, tofu, fortified cereals'],
        ['Vitamin C (helps absorb plant iron)', 'citrus, bell peppers, strawberries, kiwi'],
        ['Magnesium (may ease cramps)', 'dark chocolate, pumpkin seeds, almonds, leafy greens'],
        ['Omega-3 (calms inflammation)', 'salmon, sardines, walnuts, chia seeds'],
      ],
      tip: 'Warm drinks and plenty of water can help with cramps and bloating.',
    },
  },
  {
    key: 'follicular',
    name: 'Follicular phase',
    color: 'follicular',
    happening: 'After the period, estrogen climbs steadily as the ovaries prepare an egg. The uterine lining starts to rebuild.',
    feel: 'Energy, mood, focus and motivation usually rise. Many people feel their most social and optimistic in this phase.',
    move: {
      text: 'Workouts often feel easier and recovery is quicker. A great time to push a bit harder.',
      focus: ['Progressive strength training: adding weight or reps', 'Higher-intensity cardio and intervals', 'Trying a new class or skill'],
    },
    eat: {
      text: 'Fuel the extra energy and support muscle building.',
      items: [
        ['Protein', 'eggs, chicken, fish, Greek yogurt, beans, tofu'],
        ['Complex carbs (workout fuel)', 'oats, rice, potatoes, whole-grain bread'],
        ['Fiber and gut-friendly foods', 'vegetables, berries, whole grains, yogurt, kefir, kimchi'],
      ],
      tip: 'Your appetite may be a little lower now than later in the cycle.',
    },
  },
  {
    key: 'ovulation',
    name: 'Ovulation & fertile window',
    color: 'fertile',
    happening: 'Estrogen peaks, then a surge of hormones releases an egg. The fertile window is the few days before ovulation through the day after, when pregnancy is most likely.',
    feel: 'Energy, confidence and sex drive often peak. Discharge may become clear and stretchy, like egg whites. Some feel a mild one-sided twinge in the lower belly.',
    move: {
      text: 'Often when you feel strongest. A good time for your hardest sessions.',
      focus: ['Heavy lifts and high-intensity workouts', 'Sprints, power and speed work', 'Warm up well: joints can be a little looser around ovulation'],
    },
    eat: {
      text: 'Keep meals colorful and balanced to support the body through its peak.',
      items: [
        ['Antioxidants', 'berries, tomatoes, leafy greens, colorful vegetables'],
        ['Zinc', 'pumpkin seeds, chickpeas, beef, cashews'],
        ['Fiber', 'vegetables, fruit, whole grains, beans'],
      ],
      tip: 'Stay well hydrated, especially around hard workouts.',
    },
  },
  {
    key: 'luteal',
    name: 'Luteal phase',
    color: 'luteal',
    happening: 'After ovulation, progesterone rises and body temperature goes up slightly. If there\'s no pregnancy, hormones drop near the end, which brings on the period.',
    feel: 'The first half is usually steady. In the last days (PMS), bloating, cravings, tender breasts, mood swings, poorer sleep and lower energy are common. Feeling hungrier is normal: the body burns a little more energy now.',
    move: {
      text: 'You may feel warmer and tire a bit sooner, especially late in this phase. Keep moving, but adjust the intensity to how you feel.',
      focus: ['Moderate strength training', 'Steady cardio like jogging, cycling or swimming', 'Pilates, yoga and walks as PMS sets in'],
    },
    eat: {
      text: 'Steady energy and a few key nutrients can ease PMS.',
      items: [
        ['Complex carbs (steady mood and fewer cravings)', 'oats, sweet potatoes, brown rice, whole grains'],
        ['Magnesium', 'leafy greens, pumpkin seeds, avocado, bananas, dark chocolate'],
        ['Calcium (linked to milder PMS)', 'yogurt, milk, cheese, fortified plant milk, tofu'],
        ['Vitamin B6', 'chickpeas, salmon, potatoes, bananas'],
      ],
      tip: 'Less salt, alcohol and caffeine can help with bloating, sleep and mood.',
    },
  },
];

// Typical day ranges for each phase, from the predicted cycle.
export function phaseRanges(a) {
  const len = a.cycleLength;
  const period = Math.min(a.periodLength, len);
  const ovDay = Math.max(len - a.settings.lutealLength, a.periodLength + 1) + 1;
  const fertileFrom = Math.max(ovDay - 5, period + 1);
  const fertileTo = Math.min(ovDay + 1, len);
  return {
    menstrual: [1, period],
    follicular: fertileFrom - 1 >= period + 1 ? [period + 1, fertileFrom - 1] : null,
    ovulation: [fertileFrom, fertileTo],
    luteal: fertileTo + 1 <= len ? [fertileTo + 1, len] : null,
  };
}

export function currentGuideKey(a) {
  const c = a.current;
  if (!c) return null;
  if (c.onPeriod) return 'menstrual';
  if (c.phase === 'fertile' || c.phase === 'ovulation') return 'ovulation';
  if (c.phase === 'late') return 'luteal';
  return c.phase;
}

function range(r) {
  if (!r) return '';
  return r[0] === r[1] ? `Day ${r[0]}` : `Days ${r[0]}–${r[1]}`;
}

export function guideHtml(a) {
  const ranges = phaseRanges(a);
  const now = currentGuideKey(a);
  return GUIDE.map((p) => `
    <details class="phase phase-${p.color}" id="phase-${p.key}" ${p.key === now ? 'open' : ''}>
      <summary>
        <span class="phase-dot"></span>
        <span class="phase-name">${esc(p.name)}${p.key === now ? ' <span class="pill">now</span>' : ''}</span>
        <span class="phase-days">${esc(range(ranges[p.key]))}</span>
      </summary>
      <div class="phase-body">
        <p>${esc(p.happening)}</p>
        <h4>How you might feel</h4>
        <p>${esc(p.feel)}</p>
        <h4>Movement</h4>
        <p>${esc(p.move.text)}</p>
        <ul>${p.move.focus.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
        <h4>Nutrition</h4>
        <p>${esc(p.eat.text)}</p>
        <ul class="foods">${p.eat.items.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>
        <p class="hint">${esc(p.eat.tip)}</p>
      </div>
    </details>`).join('');
}
