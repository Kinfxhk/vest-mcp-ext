// Vest MCP Bridge — Native <dialog> Confirmation Modal for AI Write Actions
// Follows modern-web-guidance `dialog` best practices:
// - Native <dialog> opened with showModal() (no role="dialog" or aria-modal).
// - Safe action ("Reject") receives `autofocus`.
// - Resets dialog.returnValue = '' in close listener so Esc/dismiss never leaks stale values.
// - Prevents page scroll behind modal via overscroll-behavior: contain on dialog:modal & ::backdrop.
import { t } from '../shared/i18n.js';

const STYLE_ID = 'vmb-confirm-dialog-style';

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    dialog.vmb-confirm-dialog {
      padding: 0;
      border: 1px solid #32353b;
      border-radius: 8px;
      background: #18191c;
      color: #f3f4f6;
      max-width: 440px;
      width: calc(100vw - 32px);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }
    dialog.vmb-confirm-dialog:modal {
      overscroll-behavior: contain;
    }
    dialog.vmb-confirm-dialog::backdrop {
      background: rgba(0, 0, 0, 0.65);
      overflow: hidden;
      overscroll-behavior: contain;
    }
    .vmb-confirm-head {
      padding: 14px 16px;
      border-bottom: 1px solid #2b2e34;
    }
    .vmb-confirm-head h1 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: #f9fafb;
    }
    .vmb-confirm-body {
      padding: 14px 16px;
      font-size: 13px;
      color: #d1d5db;
    }
    .vmb-confirm-body p {
      margin: 0 0 10px 0;
    }
    .vmb-confirm-pre {
      margin: 0;
      padding: 10px 12px;
      background: #111215;
      border: 1px solid #2b2e34;
      border-radius: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #e5e7eb;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .vmb-confirm-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding: 12px 16px;
      border-top: 1px solid #2b2e34;
    }
    .vmb-confirm-btn {
      padding: 7px 14px;
      border-radius: 5px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid #32353b;
    }
    .vmb-confirm-reject {
      background: #222428;
      color: #f3f4f6;
    }
    .vmb-confirm-approve {
      background: #3b82f6;
      border-color: #3b82f6;
      color: #ffffff;
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

/**
 * Show a native modal confirmation dialog on the Vest page and resolve true (approved) or false (rejected).
 */
export function requestWriteConfirmation({ toolName, args, locale = 'en', doc = globalThis.document }) {
  if (!doc?.createElement || !doc?.body) {
    return Promise.resolve(false);
  }
  ensureStyles(doc);

  return new Promise((resolve) => {
    const dialog = doc.createElement('dialog');
    dialog.className = 'vmb-confirm-dialog';
    dialog.dataset.vmbUi = '1';
    dialog.setAttribute('aria-labelledby', 'vmb-confirm-title');

    const head = doc.createElement('div');
    head.className = 'vmb-confirm-head';
    const title = doc.createElement('h1');
    title.id = 'vmb-confirm-title';
    title.textContent = t(locale, 'confirmTitle');
    head.appendChild(title);

    const body = doc.createElement('div');
    body.className = 'vmb-confirm-body';
    const sub = doc.createElement('p');
    sub.textContent = t(locale, 'confirmSubtitle');
    const pre = doc.createElement('pre');
    pre.className = 'vmb-confirm-pre';
    pre.textContent = JSON.stringify({ tool: toolName, arguments: args }, null, 2);
    body.append(sub, pre);

    const form = doc.createElement('form');
    form.method = 'dialog';
    form.className = 'vmb-confirm-actions';

    const rejectBtn = doc.createElement('button');
    rejectBtn.type = 'submit';
    rejectBtn.value = 'reject';
    rejectBtn.className = 'vmb-confirm-btn vmb-confirm-reject';
    rejectBtn.autofocus = true;
    rejectBtn.textContent = t(locale, 'confirmReject');

    const approveBtn = doc.createElement('button');
    approveBtn.type = 'submit';
    approveBtn.value = 'approve';
    approveBtn.className = 'vmb-confirm-btn vmb-confirm-approve';
    approveBtn.textContent = t(locale, 'confirmApprove');

    form.append(rejectBtn, approveBtn);
    dialog.append(head, body, form);
    doc.body.appendChild(dialog);

    dialog.addEventListener(
      'close',
      () => {
        const approved = dialog.returnValue === 'approve';
        dialog.returnValue = '';
        dialog.remove();
        resolve(approved);
      },
      { once: true },
    );

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.remove();
      resolve(false);
    }
  });
}
