import React, { useState } from 'react';
import type { TranslationKey } from '../../../app/providers/LanguageContext';

interface InstructorPublicContactProps {
  /** The published number, or an empty string when nothing is published. */
  readonly value: string;
  readonly onSave: (publicPhoneNumber: string) => Promise<void>;
  readonly t: (key: TranslationKey) => string;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/** The only place where an instructor publishes a phone. It never shows the private one. */
export const InstructorPublicContact: React.FC<InstructorPublicContactProps> = ({
  value,
  onSave,
  t,
}) => {
  const [received, setReceived] = useState(value);
  const [baseline, setBaseline] = useState(value);
  const [draft, setDraft] = useState(value);
  const [status, setStatus] = useState<SaveStatus>('idle');

  // A number changed elsewhere replaces the field unless it is being edited.
  if (value !== received) {
    setReceived(value);
    if (draft === baseline) setDraft(value);
    setBaseline(value);
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const next = draft.trim();
    setStatus('saving');
    try {
      await onSave(next);
      setDraft(next);
      setBaseline(next);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  };

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="border border-slate-200/70 dark:border-slate-800/70 p-6 bg-[var(--card-bg)] rounded-xs shadow-xs space-y-3"
    >
      <label
        htmlFor="instructor-public-phone"
        className="type-caption uppercase text-[var(--ink-dim)] block"
      >
        {t('instructorPublicPhone')}
      </label>
      <div className="flex flex-col sm:flex-row gap-3">
        <input
          id="instructor-public-phone"
          type="tel"
          maxLength={32}
          value={draft}
          disabled={status === 'saving'}
          aria-describedby="instructor-public-phone-hint"
          onChange={(event) => {
            setDraft(event.target.value);
            setStatus('idle');
          }}
          className="w-full sm:max-w-xs border border-[var(--border)] bg-transparent px-3.5 py-2 type-body text-[var(--ink)] focus:border-[var(--ink)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={status === 'saving' || draft.trim() === baseline}
          className="border border-[var(--border)] px-3.5 py-2 type-button uppercase disabled:opacity-50"
        >
          {t(status === 'saving' ? 'saving' : 'instructorPublicPhoneSave')}
        </button>
      </div>
      <p id="instructor-public-phone-hint" className="type-caption text-[var(--ink-dim)]">
        {t('instructorPublicPhoneHint')}
      </p>
      <p role="status" className="type-caption text-[var(--ink)]">
        {status === 'saved' ? t('instructorPublicPhoneSaved') : null}
        {status === 'error' ? t('instructorPublicPhoneError') : null}
      </p>
    </form>
  );
};
