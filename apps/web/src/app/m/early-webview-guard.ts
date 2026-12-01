import { dictionary } from "./i18n";

// Keep the executed script ES5-only. New syntax is only parsed inside Function,
// where an unsupported engine throws into our catch instead of losing the page.
// All text is trusted, static translation data; no session or user data is read.
// No project Browserslist override: Next 16.3.3 targets Chrome/Edge/Firefox 111
// and Safari 16.4. Keep probes within that baseline (not newer APIs).
export const EARLY_WEBVIEW_GUARD = `
(function () {
  var supported = false;
  try {
    supported = new Function('var value = { n: 1 }; return (value?.n ?? 0) === 1;')() &&
      new Function('class Probe { static ready; static { this.ready = true; } #value; hasValue(value) { return #value in value; } } return Probe.ready && new Probe().hasValue(new Probe());')() &&
      typeof window.globalThis !== 'undefined' &&
      typeof window.Promise === 'function' &&
      typeof window.Map === 'function' &&
      typeof window.Set === 'function' &&
      typeof window.fetch === 'function' &&
      typeof window.AbortController === 'function' &&
      typeof window.URLSearchParams === 'function' &&
      typeof Object.fromEntries === 'function' &&
      typeof Object.hasOwn === 'function' &&
      typeof window.structuredClone === 'function' &&
      typeof String.prototype.replaceAll === 'function' &&
      typeof Array.prototype.flatMap === 'function' &&
      typeof Array.prototype.at === 'function' &&
      typeof Array.prototype.findLast === 'function' &&
      typeof Array.prototype.findLastIndex === 'function';
  } catch (error) {}
  if (supported) return;
  var panel = document.createElement('div');
  panel.id = 'mobile-webview-update';
  panel.setAttribute('role', 'alert');
  panel.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;overflow:auto;background:#ffffff;color:#24394e;padding:40px 24px;font-family:Arial,sans-serif;font-size:18px;line-height:1.6;text-align:left;';
  var thai = document.createElement('p');
  thai.lang = 'th';
  thai.textContent = ${JSON.stringify(dictionary.th.webviewUpdate)};
  var english = document.createElement('p');
  english.lang = 'en';
  english.textContent = ${JSON.stringify(dictionary.en.webviewUpdate)};
  var link = document.createElement('a');
  link.href = 'https://play.google.com/store/apps/details?id=com.google.android.webview';
  link.textContent = ${JSON.stringify(dictionary.th.webviewUpdateButton + " / " + dictionary.en.webviewUpdateButton)};
  link.style.cssText = 'display:block;margin-top:24px;padding:14px;background:#24394e;color:#ffffff;text-decoration:none;border-radius:6px;text-align:center;';
  panel.appendChild(thai);
  panel.appendChild(english);
  panel.appendChild(link);
  document.body.appendChild(panel);
}());
`;
