import React, { useEffect, useState } from "react";
import { ExternalLinkIcon, MailIcon } from "../icons/InfraIcons";
import type { UtilityEmailDraft } from "../lib/evidenceReport";

interface EmailComposerProps {
  open: boolean;
  email: UtilityEmailDraft;
  onClose: () => void;
}

/**
 * Self-contained pre-filled Utility Inquiry Draft card supporting native RFC 6068 mailto:,
 * Gmail Web, Outlook Web, and one-click clipboard copy across desktop & mobile browsers.
 */
export const EmailComposer: React.FC<EmailComposerProps> = React.memo(({ open, email, onClose }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [email.subject, open]);

  if (!open) return null;

  const handleCopy = () => {
    try {
      navigator.clipboard?.writeText(`Subject: ${email.subject}\n\n${email.body}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  return (
    <div className="email-composer-box" role="region" aria-label="Drafted utility inquiry email">
      <div className="email-composer-head">
        <strong>Pre-Filled Utility Inquiry Draft</strong>
        <button
          type="button"
          className="hint-dismiss"
          onClick={onClose}
          aria-label="Close email draft"
          style={{ color: "var(--ink-2)" }}
        >
          ×
        </button>
      </div>
      <div className="email-composer-subject">
        <span>Subject:</span> {email.subject}
      </div>
      <pre className="email-composer-body">{email.body}</pre>
      <div className="act-btns" style={{ marginTop: 8 }}>
        <a className="btn primary" href={email.mailtoHref} title="Open directly in your default Mail app">
          <MailIcon size={13} /> Open Mail App
        </a>
        <a
          className="btn"
          href={email.gmailHref}
          target="_blank"
          rel="noopener noreferrer"
          title="Open pre-filled draft in Gmail web"
        >
          <ExternalLinkIcon size={12} /> Gmail Web
        </a>
        <a
          className="btn"
          href={email.outlookHref}
          target="_blank"
          rel="noopener noreferrer"
          title="Open pre-filled draft in Outlook Web"
        >
          <ExternalLinkIcon size={12} /> Outlook Web
        </a>
        <button type="button" className="btn" onClick={handleCopy}>
          {copied ? "✓ Email Copied" : "Copy Email"}
        </button>
      </div>
    </div>
  );
});
