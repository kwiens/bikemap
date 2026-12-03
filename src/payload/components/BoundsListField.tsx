'use client';

/**
 * A list of bounding boxes, typed one `[west, south, east, north]` per line.
 *
 * Payload's own `json` field renders a code editor whose scripts come from a
 * CDN, and the admin's Content-Security-Policy blocks external scripts, so that
 * editor sits on its loading spinner forever. A textarea needs nothing loaded,
 * and one box per line is easier to read and paste than a JSON document.
 *
 * The text is the source of truth while typing. Each change writes the parsed
 * boxes back to the form; a line that does not parse is written through as
 * its raw text, so the field's validator names the bad box instead of the save
 * silently keeping the last good list.
 */
import { useField } from '@payloadcms/ui';
import type { JSONFieldClientProps } from 'payload';
import { useEffect, useRef, useState } from 'react';
import { Banner, FieldShell, inputStyle, useFieldId } from './admin-ui';
import { formatBoundsList, parseBoundsList } from './bounds-list';

export function BoundsListField({
  field,
  path,
  readOnly,
}: JSONFieldClientProps) {
  const { errorMessage, setValue, showError, value } = useField<unknown>({
    path,
  });
  const [text, setText] = useState(() => formatBoundsList(value));
  // What this field last wrote, so an outside change (a reset, a reload after
  // saving) can be told apart from the echo of our own typing.
  const writtenRef = useRef<unknown>(value);

  useEffect(() => {
    if (sameValue(value, writtenRef.current)) return;
    writtenRef.current = value;
    setText(formatBoundsList(value));
  }, [value]);

  const label = typeof field?.label === 'string' ? field.label : 'Bounds';
  const description = field?.admin?.description
    ? String(field.admin.description)
    : undefined;
  const inputId = useFieldId(path);

  return (
    <FieldShell
      description={description}
      htmlFor={inputId}
      label={label}
      path={path}
      required={field?.required}
    >
      <textarea
        className="field-type__wrap"
        disabled={readOnly}
        id={inputId}
        onChange={(event) => {
          const next = parseBoundsList(event.target.value);
          setText(event.target.value);
          writtenRef.current = next;
          setValue(next);
        }}
        placeholder="[-85.31, 35.04, -85.29, 35.06]"
        rows={Math.max(3, text.split('\n').length + 1)}
        spellCheck={false}
        style={{
          ...inputStyle(true),
          ...(showError
            ? { border: '1px solid var(--theme-error-500, #c00)' }
            : {}),
          resize: 'vertical',
        }}
        value={text}
      />
      {showError && errorMessage && (
        <Banner tone="error">{errorMessage}</Banner>
      )}
    </FieldShell>
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
