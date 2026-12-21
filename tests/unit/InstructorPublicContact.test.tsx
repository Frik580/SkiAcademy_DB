import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InstructorPublicContact } from '../../src/features/instructor-workspace/components/InstructorPublicContact';

const t = (key: string) => key;
const field = () => screen.getByLabelText('instructorPublicPhone') as HTMLInputElement;
const submit = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button'));
  });

describe('InstructorPublicContact', () => {
  it('publishes, changes and removes the number', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<InstructorPublicContact value="" onSave={onSave} t={t} />);
    expect(screen.getByRole('button')).toBeDisabled();

    fireEvent.change(field(), { target: { value: ' +7 701 555 66 77 ' } });
    await submit();
    expect(onSave).toHaveBeenLastCalledWith('+7 701 555 66 77');
    expect(screen.getByRole('status')).toHaveTextContent('instructorPublicPhoneSaved');

    fireEvent.change(field(), { target: { value: '' } });
    await submit();
    expect(onSave).toHaveBeenLastCalledWith('');
  });

  it('keeps the typed number after an error', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('refused'));
    render(<InstructorPublicContact value="+7 701 111 22 33" onSave={onSave} t={t} />);
    fireEvent.change(field(), { target: { value: 'call me' } });
    await submit();
    expect(screen.getByRole('status')).toHaveTextContent('instructorPublicPhoneError');
    expect(field().value).toBe('call me');
  });

  it('follows a change from elsewhere unless the field is being edited', () => {
    const view = (value: string) => (
      <InstructorPublicContact value={value} onSave={vi.fn()} t={t} />
    );
    const { rerender } = render(view('+7 701 111 22 33'));
    rerender(view('+7 702 222 33 44'));
    expect(field().value).toBe('+7 702 222 33 44');
    fireEvent.change(field(), { target: { value: '+7 703' } });
    rerender(view(''));
    expect(field().value).toBe('+7 703');
  });
});
