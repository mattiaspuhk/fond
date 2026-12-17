/**
 * Makes recorded payloads safe to keep as fixtures: sender, recipient and account IDs
 * become stable fakes, message IDs are replaced, and URL query strings (signed CDN tokens,
 * sharer tracking IDs such as igsh, _t, _r, u_code) lose their values.
 */
export class Sanitizer {
  private ids = new Map<string, string>();
  private mids = new Map<string, string>();

  fakeId(real: string): string {
    let f = this.ids.get(real);
    if (!f) {
      f = `FAKE_IGSID_${this.ids.size + 1}`;
      this.ids.set(real, f);
    }
    return f;
  }

  fakeMid(real: string): string {
    let f = this.mids.get(real);
    if (!f) {
      f = `FAKE_MID_${this.mids.size + 1}`;
      this.mids.set(real, f);
    }
    return f;
  }

  url(raw: string): string {
    try {
      const u = new URL(raw);
      const keys = [...new Set([...u.searchParams.keys()])];
      u.search = '';
      for (const k of keys) u.searchParams.append(k, 'REDACTED');
      return u.toString();
    } catch {
      return raw;
    }
  }

  /** Deep copy with IDs and URLs replaced. */
  value(v: unknown, key = ''): unknown {
    if (typeof v === 'string') {
      if (key === 'mid') return this.fakeMid(v);
      if (/^https?:\/\//.test(v)) return this.url(v);
      return v.replace(/https?:\/\/[^\s"'<>]+/g, (u) => this.url(u));
    }
    if (typeof v === 'number' && key === 'id') return this.fakeId(String(v));
    if (Array.isArray(v)) return v.map((x) => this.value(x, key));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if ((k === 'sender' || k === 'recipient' || k === 'from') && x && typeof x === 'object' && 'id' in x) {
          out[k] = { ...(this.value(x) as object), id: this.fakeId(String((x as { id: unknown }).id)) };
        } else if (k === 'id' && typeof x === 'string' && /^\d+$/.test(x)) {
          out[k] = this.fakeId(x);
        } else {
          out[k] = this.value(x, k);
        }
      }
      return out;
    }
    return v;
  }
}
