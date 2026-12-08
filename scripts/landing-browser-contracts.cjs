'use strict';

const assert = require('node:assert/strict');

const VIEWPORT_WIDTHS = Object.freeze([320, 360, 390, 430, 768, 1024, 1440, 1920]);
const CSS_ZOOM_STRESS_VIEWPORTS = Object.freeze([
  Object.freeze({ width: 390, height: 844 }),
  Object.freeze({ width: 844, height: 390 }),
  Object.freeze({ width: 1440, height: 900 }),
]);

// Playwright's visibility check permits opacity:0. Inspect the whole ancestor
// chain so disabled page JavaScript cannot leave essential SSR content hidden.
async function assertOpaque(locator, name) {
  assert.equal(await locator.count(), 1, `${name}: expected one essential element.`);
  const result = await locator.evaluate(element => {
    let opacity = 1;
    const hidden = [];
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)
        || style.contentVisibility === 'hidden') hidden.push(parent.tagName.toLowerCase());
      opacity *= Number(style.opacity);
    }
    const rect = element.getBoundingClientRect();
    return { opacity, hidden, width: rect.width, height: rect.height };
  });
  assert.deepEqual(result.hidden, [], `${name}: an ancestor hides essential content.`);
  assert.ok(Number.isFinite(result.opacity) && result.opacity >= 0.9,
    `${name}: effective opacity ${result.opacity} must be at least 0.9.`);
  assert.ok(result.width > 0 && result.height > 0, `${name}: essential content has no painted box.`);
  return result;
}

async function assertNoHorizontalOverflow(page, label) {
  const sizes = await page.evaluate(() => ({
    viewport: innerWidth,
    content: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0),
  }));
  assert.ok(sizes.content <= sizes.viewport + 1,
    `${label}: ${sizes.content}px content exceeds ${sizes.viewport}px viewport.`);
}

async function assertKeyboardControl(locator, name) {
  await assertOpaque(locator, name);
  assert.equal(await locator.isEnabled(), true, `${name}: control must be enabled.`);
  await locator.scrollIntoViewIfNeeded();
  await locator.focus();
  const result = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const label = element.getAttribute('aria-label')
      || Array.from(element.labels || []).map(node => node.textContent).join(' ')
      || element.textContent;
    return { focused: document.activeElement === element, tabIndex: element.tabIndex,
      name: label?.trim(), left: rect.left, right: rect.right, viewport: innerWidth };
  });
  assert.ok(result.name, `${name}: control must retain an accessible label.`);
  assert.ok(result.tabIndex >= 0 && result.focused, `${name}: control must retain keyboard focus.`);
  assert.ok(result.left >= -1 && result.right <= result.viewport + 1,
    `${name}: control is clipped horizontally (${result.left}..${result.right} of ${result.viewport}px).`);
}

// CSS zoom is a reproducible reflow stress case, not certification of native
// browser zoom. Preserve the caller's viewport, style and scroll on every exit.
async function assertCssZoomReflow(page, {
  label, essentialSelectors, controlSelectors, exerciseControls, capture,
}) {
  const viewport = page.viewportSize();
  const original = await page.evaluate(() => ({ zoom: document.documentElement.style.zoom,
    x: scrollX, y: scrollY }));
  try {
    for (const size of CSS_ZOOM_STRESS_VIEWPORTS) {
      await page.setViewportSize(size);
      await page.evaluate(() => { document.documentElement.style.zoom = '2'; scrollTo(0, 0); });
      const scenario = `${label} CSS zoom200% stress ${size.width}x${size.height}`;
      try {
        assert.equal(await page.evaluate(() => Number(getComputedStyle(document.documentElement).zoom)), 2,
          `${scenario}: CSS zoom must be applied.`);
        await assertNoHorizontalOverflow(page, scenario);
        for (const selector of essentialSelectors) {
          const essential = page.locator(selector);
          await assertOpaque(essential, `${scenario} ${selector}`);
          const box = await essential.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, viewport: innerWidth,
              content: element.scrollWidth, width: element.clientWidth };
          });
          assert.ok(box.left >= -1 && box.right <= box.viewport + 1,
            `${scenario} ${selector}: essential content is clipped horizontally.`);
          assert.ok(box.content <= box.width + 1,
            `${scenario} ${selector}: text or content overflows its own box (${box.content}px of ${box.width}px).`);
        }
        for (const selector of controlSelectors) {
          await assertKeyboardControl(page.locator(selector), `${scenario} ${selector}`);
        }
        await exerciseControls(scenario);
        await assertNoHorizontalOverflow(page, `${scenario} after interaction`);
      } finally {
        if (capture) await capture(size);
      }
    }
  } finally {
    await page.evaluate(zoom => { document.documentElement.style.zoom = zoom; }, original.zoom);
    if (viewport) await page.setViewportSize(viewport);
    await page.evaluate(({ x, y }) => { document.activeElement?.blur(); scrollTo(x, y); }, original);
  }
}

function monetaryAmount(text) {
  const digits = text.replace(/[^\d.,]/g, '').replace(/[.,]\d{2}$/, '').replace(/\D/g, '');
  assert.ok(digits, 'Expected a rendered monetary amount.');
  return Number(digits);
}

async function setRangeWithKeyboard(input, target) {
  const min = Number(await input.getAttribute('min'));
  const max = Number(await input.getAttribute('max'));
  const step = Number(await input.getAttribute('step'));
  assert.ok(Number.isFinite(target) && target >= min && target <= max && step > 0);
  const fromMinimum = target - min <= max - target;
  const presses = (fromMinimum ? target - min : max - target) / step;
  assert.ok(Number.isInteger(presses), 'Keyboard target must respect the declared range step.');
  await input.focus();
  assert.equal(await input.evaluate(element => element === document.activeElement), true);
  await input.press(fromMinimum ? 'Home' : 'End');
  for (let index = 0; index < presses; index += 1) {
    await input.press(fromMinimum ? 'ArrowRight' : 'ArrowLeft');
  }
  assert.equal(await input.inputValue(), String(target));
}

async function installAmountFeedbackProbe(context, selector) {
  await context.addInitScript(({ selector }) => {
    window.__landingAmountAnimations = [];
    const nativeAnimate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = nativeAnimate.call(this, frames, options);
      if (this.matches(selector)) {
        window.__landingAmountAnimations.push({
          duration: typeof options === 'number' ? options : options?.duration,
          frames,
          state: animation.playState,
          focusedId: document.activeElement?.id || null,
        });
      }
      return animation; // Observe the real animation; do not replace or finish it.
    };
  }, { selector });
}

async function assertAmountFeedback(page, { outputSelector, inputSelector, nextValue, nextAmount }) {
  const output = page.locator(outputSelector);
  const input = page.locator(inputSelector);
  assert.equal(await output.count(), 1);
  assert.equal(await page.evaluate(() => window.__landingAmountAnimations.length), 0,
    'Amount feedback must not run on mount.');
  assert.equal(await output.evaluate(element => element.getAnimations().length), 0);
  const before = monetaryAmount(await output.innerText());
  await input.focus();
  await input.press('ArrowRight');
  assert.equal(await input.inputValue(), String(nextValue));
  assert.equal(monetaryAmount(await output.innerText()), nextAmount);
  assert.notEqual(nextAmount, before);
  await page.waitForFunction(() => window.__landingAmountAnimations.length > 0);
  const calls = await page.evaluate(() => window.__landingAmountAnimations);
  assert.equal(calls.length, 1, 'One changed amount should trigger one feedback animation.');
  assert.equal(calls[0].duration, 180);
  assert.equal(calls[0].state, 'running');
  assert.equal(calls[0].focusedId, await input.getAttribute('id'));
  assert.ok(Array.isArray(calls[0].frames) && calls[0].frames.length >= 2);
  assert.match(calls[0].frames[0].transform, /translateY\(3px\)/);
  assert.match(calls[0].frames.at(-1).transform, /translateY\(0(?:px)?\)/);
  assert.ok(calls[0].frames.every(frame => frame.opacity == null || Number(frame.opacity) >= 0.9),
    'Amount feedback must preserve readable opacity.');
  await page.waitForFunction(selector => document.querySelector(selector).getAnimations()
    .every(animation => animation.playState !== 'running'), outputSelector);
  assert.equal(await input.evaluate(element => element === document.activeElement), true,
    'Feedback must not move keyboard focus.');
  await assertOpaque(output, 'Completed amount feedback');
}

// Public landings keep a discoverable privacy control in the document flow.
// The initial consent panel still overlays intentionally until the visitor decides.
async function assertInlineCookieSettings(page, label) {
  const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
  const original = page.viewportSize();
  try {
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      const layout = await settings.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const footer = document.querySelector('footer').getBoundingClientRect();
        return { position: getComputedStyle(element).position, top: rect.top,
          left: rect.left, right: rect.right, height: rect.height,
          footerBottom: footer.bottom, viewport: innerWidth, viewportHeight: innerHeight };
      });
      assert.equal(layout.position, 'static', label + ': settings must not float over content');
      assert.ok(layout.top >= layout.footerBottom - 1 && layout.top >= layout.viewportHeight,
        label + ': settings must follow the footer and not cover the hero');
      assert.ok(layout.height >= 44 && layout.left >= -1 && layout.right <= layout.viewport + 1,
        label + ': settings must fit the viewport and retain a usable target');
      await assertNoHorizontalOverflow(page, label + ' cookie settings ' + width);
    }
    await settings.scrollIntoViewIfNeeded();
    await settings.focus();
    await settings.press('Enter');
    await page.getByRole('button', { name: 'Guardar selección', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Cerrar sin guardar', exact: true }).click();
    await page.getByRole('button', { name: 'Guardar selección', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await settings.evaluate(element => document.activeElement === element), true,
      label + ': closing settings must restore focus');
    await settings.press('Enter');
    await page.getByRole('button', { name: 'Rechazar opcionales', exact: true }).click();
    await page.getByRole('button', { name: 'Rechazar opcionales', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await settings.evaluate(element => document.activeElement === element), true,
      label + ': saving settings must restore focus');
    assert.equal(await page.getByRole('button', { name: 'Cerrar', exact: true }).count(), 0,
      label + ': a successful choice must not produce a persistent floating notice');
  } finally {
    if (original) await page.setViewportSize(original);
    await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo({ top: 0, behavior: 'instant' }); });
  }
}

module.exports = { assertInlineCookieSettings, VIEWPORT_WIDTHS, assertOpaque, assertNoHorizontalOverflow, assertCssZoomReflow,
  monetaryAmount, setRangeWithKeyboard, installAmountFeedbackProbe, assertAmountFeedback };
