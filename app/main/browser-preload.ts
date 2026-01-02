import { ipcRenderer } from "electron";

// Receive controller actions from main and perform DOM interactions inside the
// BrowserView page context. Keep these simple and defensive.
ipcRenderer.on("conductor:action", (_event, action) => {
  try {
    const { type } = action || {};
    if (type === "click") {
      const el = document.querySelector(action.selector) as HTMLElement | null;
      if (!el) {
        console.warn('conductor: click selector not found', action.selector);
      } else {
        try {
          // Prefer native click when available
          if (typeof (el as any).click === 'function') {
            (el as any).click();
          }
        } catch (e) {}
        try {
          // Dispatch pointer + mouse events to better simulate user interaction
          const evtOpts: any = { bubbles: true, composed: true };
          try { el.dispatchEvent(new PointerEvent('pointerdown', evtOpts)); } catch (e) {}
          try { el.dispatchEvent(new MouseEvent('mousedown', evtOpts)); } catch (e) {}
          try { el.dispatchEvent(new MouseEvent('mouseup', evtOpts)); } catch (e) {}
          try { el.dispatchEvent(new MouseEvent('click', evtOpts)); } catch (e) {}
        } catch (e) {}
        try {
          // If the element is within a form, try submitting as a fallback
          const form = el.closest && (el.closest('form') as HTMLFormElement | null);
          if (form) {
            try { form.submit(); } catch (e) { form.dispatchEvent(new Event('submit', { bubbles: true })); }
          }
        } catch (e) {}
      }
    }

    if (type === "type") {
      const el = document.querySelector(action.selector) as HTMLInputElement | null;
      if (el) {
        el.focus();
        el.value = action.text || "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }

    if (type === 'press') {
      try {
        const el = document.querySelector(action.selector) as HTMLElement | null;
        const key = action.key || 'Enter';
        if (el) {
          el.focus();
          const ev = new KeyboardEvent('keydown', { key, bubbles: true });
          el.dispatchEvent(ev);
          const ev2 = new KeyboardEvent('keyup', { key, bubbles: true });
          el.dispatchEvent(ev2);
        } else {
          // fallback: dispatch to body
          const ev = new KeyboardEvent('keydown', { key, bubbles: true });
          document.body.dispatchEvent(ev);
          const ev2 = new KeyboardEvent('keyup', { key, bubbles: true });
          document.body.dispatchEvent(ev2);
        }
      } catch (e) { }
    }

    if (type === 'submit') {
      try {
        const el = document.querySelector(action.selector) as HTMLElement | null;
        let form: HTMLFormElement | null = null;
        if (el) form = el.closest('form');
        if (!form) form = document.querySelector('form');
        if (form) {
          try { (form as HTMLFormElement).submit(); } catch (e) { form.dispatchEvent(new Event('submit', { bubbles: true })); }
        }
      } catch (e) { }
    }

    if (type === "scroll") {
      window.scrollBy(0, action.direction === "down" ? 800 : -800);
    }
  } catch (err) {
    // swallow errors to avoid breaking page scripts
    console.warn("conductor action error:", err);
  }
});
