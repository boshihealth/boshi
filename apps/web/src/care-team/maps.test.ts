import { describe, expect, it } from 'vitest';
import { directionsHref, mapAppFor, mapsPlatform } from './maps.ts';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

describe('mapsPlatform', () => {
  it('tells iPhones, iPads, Android phones and computers apart', () => {
    expect(mapsPlatform(IPHONE, 5)).toBe('apple');
    // iPadOS says it is a Mac; only the touch screen gives it away.
    expect(mapsPlatform(IPAD_AS_MAC, 5)).toBe('apple');
    expect(mapsPlatform(IPAD_AS_MAC, 0)).toBe('web');
    expect(mapsPlatform(ANDROID, 5)).toBe('android');
    expect(mapsPlatform(WINDOWS)).toBe('web');
  });
});

describe('mapAppFor', () => {
  it('asks on an iPhone until a choice is saved, then uses it', () => {
    expect(mapAppFor('apple', undefined)).toBeUndefined();
    expect(mapAppFor('apple', 'waze')).toBe('waze');
  });
  it("uses Android's own default map app", () => {
    expect(mapAppFor('android', 'apple')).toBe('default');
  });
  it('uses Google Maps on a computer unless another is chosen', () => {
    expect(mapAppFor('web', undefined)).toBe('google');
    expect(mapAppFor('web', 'apple')).toBe('apple');
  });
});

describe('directionsHref', () => {
  const address = '420 Maple Ave, Suite 210 & Co';
  it('builds an encoded link for each map app', () => {
    expect(directionsHref(address, 'apple')).toBe(
      'https://maps.apple.com/?q=420%20Maple%20Ave%2C%20Suite%20210%20%26%20Co',
    );
    expect(directionsHref(address, 'google')).toBe(
      'https://www.google.com/maps/search/?api=1&query=420%20Maple%20Ave%2C%20Suite%20210%20%26%20Co',
    );
    expect(directionsHref(address, 'waze')).toBe(
      'https://waze.com/ul?q=420%20Maple%20Ave%2C%20Suite%20210%20%26%20Co&navigate=yes',
    );
    expect(directionsHref(address, 'default')).toBe(
      'geo:0,0?q=420%20Maple%20Ave%2C%20Suite%20210%20%26%20Co',
    );
  });
  it('makes no link without an address', () => {
    expect(directionsHref('  ', 'google')).toBeUndefined();
    expect(directionsHref(undefined, 'apple')).toBeUndefined();
  });
});
