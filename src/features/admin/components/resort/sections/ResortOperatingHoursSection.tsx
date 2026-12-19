import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { resolveResortOperatingHours } from '@ski-academy/shared-domain';
import { useNotifications } from '../../../../../features/notifications';
import { saveResortOperatingHours } from '../../../../../features/settings';
import { useSchoolTimeZone } from '../../../../settings/schoolTimeZone';
import { useAdminProductSettingsTranslations } from '../../settings/useAdminProductSettingsTranslations';
import { ActionButton } from '../../../../../ui/ActionButton';

export function ResortOperatingHoursSection() {
  const { t } = useAdminProductSettingsTranslations();
  const { addNotification } = useNotifications();
  const school = useSchoolTimeZone();
  const [opensAt, setOpensAt] = useState('');
  const [closesAt, setClosesAt] = useState('');
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const dirty = useRef(false);
  const current = school.operatingHours;
  useEffect(() => {
    if (dirty.current || !school.ready) return;
    setOpensAt(current?.kind === 'configured' ? current.opensAt : '');
    setClosesAt(current?.kind === 'configured' ? current.closesAt : '');
  }, [current, school.ready]);

  const valid = resolveResortOperatingHours({ opensAt, closesAt }).kind === 'configured';
  const onSave = async (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!valid || !school.ready || saving) return;
    setSaving(true);
    try {
      await saveResortOperatingHours({ opensAt, closesAt });
      dirty.current = false;
      setAttempted(false);
      addNotification('success', t('configUpdated'), t('resortOperatingHoursSaved'));
    } catch {
      addNotification('error', t('configSaveError'), t('configSaveErrorDesc'));
    } finally {
      setSaving(false);
    }
  };
  const timeInput = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void
  ) => (
    <label
      htmlFor={id}
      className="space-y-1.5 block type-caption uppercase text-[var(--ink-dim)] font-medium"
    >
      {label}
      <input
        id={id}
        type="time"
        required
        value={value}
        disabled={!school.ready || saving}
        onChange={(event) => {
          dirty.current = true;
          onChange(event.target.value);
        }}
        className="w-full border border-[var(--border)] bg-[var(--bg)] px-3 py-2 type-body text-[var(--ink)] focus:outline-none focus:border-[var(--ink)] rounded-none"
      />
    </label>
  );
  return (
    <section className="border-b border-[var(--border)] pb-5 mb-4 space-y-3">
      <h5 className="type-compact uppercase text-[var(--ink)] font-medium">
        {t('resortOperatingHoursTitle')}
      </h5>
      <p className="type-caption text-[var(--ink-dim)]">{t('resortOperatingHoursHelp')}</p>
      {school.ready && current?.kind === 'unconfigured' && (
        <p className="type-caption text-[var(--ink-dim)]">
          {t('resortOperatingHoursUnconfigured')}
        </p>
      )}
      <form onSubmit={onSave} noValidate className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {timeInput('resort-opens-at', t('resortOperatingHoursOpen'), opensAt, setOpensAt)}
          {timeInput('resort-closes-at', t('resortOperatingHoursClose'), closesAt, setClosesAt)}
        </div>
        {((attempted && !valid) || current?.kind === 'invalid') && (
          <p role="alert" className="type-caption text-red-600 dark:text-red-400">
            {t('resortOperatingHoursInvalid')}
          </p>
        )}
        <div className="flex justify-end">
          <ActionButton
            type="submit"
            pending={saving}
            pendingLabel={t('saving')}
            disabled={!school.ready}
            unstyled
            className="bg-[var(--ink)] text-[var(--bg)] hover:bg-[var(--ink)]/90 px-4 py-2 type-button uppercase transition rounded-none disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {t('saveResortSettings')}
          </ActionButton>
        </div>
      </form>
    </section>
  );
}
