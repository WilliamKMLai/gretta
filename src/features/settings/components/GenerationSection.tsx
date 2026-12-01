/**
 * Generation settings (ROADMAP Phase 9): temperature, top P, top K, context
 * length, seed. Control bounds come from LIMITS.
 *
 * Commit rule (ADR-016): constrained controls — slider, spin button — commit
 * on change, because they cannot express an out-of-range value. Free-text
 * fields commit on blur or Enter: validation runs live so the error appears
 * as you type, but a half-typed `12.5` must never land in the store as `12`.
 */
import type { ReactElement } from 'react';
import {
  Field,
  Input,
  Slider,
  SpinButton,
  Text,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import type { SpinButtonOnChangeData } from '@fluentui/react-components';
import { LIMITS, seedFieldSchema } from '../settings.schema';
import { useSettingsStore } from '../settings.store';
import { useBufferedInput } from '../useBufferedInput';

const useStyles = makeStyles({
  section: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
  sliderRow: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS },
  slider: { flexGrow: 1, minWidth: 0 },
  sliderValue: { minWidth: '36px', textAlign: 'right' },
});

/** SpinButton reports either a number or the typed display string; rejects out-of-range edits. */
function spinValue(
  data: SpinButtonOnChangeData,
  bounds: { min: number; max: number },
): number | null {
  let raw: number | null = null;
  if (typeof data.value === 'number') {
    raw = data.value;
  } else if (data.displayValue !== undefined) {
    const parsed = Number(data.displayValue);
    if (Number.isFinite(parsed)) raw = Math.round(parsed);
  }
  if (raw === null || !Number.isInteger(raw) || raw < bounds.min || raw > bounds.max) {
    return null;
  }
  return raw;
}

export function GenerationSection(): ReactElement {
  const styles = useStyles();
  const temperature = useSettingsStore((state) => state.temperature);
  const topP = useSettingsStore((state) => state.topP);
  const topK = useSettingsStore((state) => state.topK);
  const contextLength = useSettingsStore((state) => state.contextLength);
  const responseReservePct = useSettingsStore((state) => state.responseReservePct);
  const seed = useSettingsStore((state) => state.seed);
  const setSettings = useSettingsStore((state) => state.setSettings);

  const seedInput = useBufferedInput({
    storeValue: seed,
    schema: seedFieldSchema,
    onCommit: (nextSeed) => {
      setSettings({ seed: nextSeed });
    },
  });

  return (
    <div className={styles.section}>
      <Field
        label={`Temperature — ${temperature.toFixed(1)}`}
        hint="Lower is more literal and repeatable; higher gives the model more room."
      >
        <div className={styles.sliderRow}>
          <Slider
            className={styles.slider}
            min={LIMITS.temperature.min}
            max={LIMITS.temperature.max}
            step={LIMITS.temperature.step}
            value={temperature}
            onChange={(_, data) => {
              setSettings({ temperature: Math.round(data.value * 10) / 10 });
            }}
            aria-label="Temperature"
          />
          <Text size={200} className={styles.sliderValue}>
            {temperature.toFixed(1)}
          </Text>
        </div>
      </Field>

      <Field label={`Top P — ${topP.toFixed(2)}`}>
        <div className={styles.sliderRow}>
          <Slider
            className={styles.slider}
            min={LIMITS.topP.min}
            max={LIMITS.topP.max}
            step={LIMITS.topP.step}
            value={topP}
            onChange={(_, data) => {
              setSettings({ topP: Math.round(data.value * 100) / 100 });
            }}
            aria-label="Top P"
          />
          <Text size={200} className={styles.sliderValue}>
            {topP.toFixed(2)}
          </Text>
        </div>
      </Field>

      <Field label="Top K">
        <SpinButton
          min={LIMITS.topK.min}
          max={LIMITS.topK.max}
          step={LIMITS.topK.step}
          value={topK}
          onChange={(_, data) => {
            const value = spinValue(data, LIMITS.topK);
            if (value !== null) setSettings({ topK: value });
          }}
        />
      </Field>

      <Field label="Context length (tokens)" hint="Ollama num_ctx; higher uses more RAM.">
        <SpinButton
          min={LIMITS.contextLength.min}
          max={LIMITS.contextLength.max}
          step={LIMITS.contextLength.step}
          value={contextLength}
          onChange={(_, data) => {
            const value = spinValue(data, LIMITS.contextLength);
            if (value !== null) setSettings({ contextLength: value });
          }}
        />
      </Field>

      <Field
        label="Reserved for the reply (%)"
        hint="The context length covers the prompt and the reply together. This share is held back so a long prompt cannot crowd out the answer."
      >
        <SpinButton
          min={LIMITS.responseReservePct.min}
          max={LIMITS.responseReservePct.max}
          step={LIMITS.responseReservePct.step}
          value={responseReservePct}
          onChange={(_, data) => {
            const value = spinValue(data, LIMITS.responseReservePct);
            if (value !== null) setSettings({ responseReservePct: value });
          }}
        />
      </Field>

      <Field
        label="Seed"
        validationMessage={seedInput.error}
        hint="Blank = random each time. A fixed seed makes repeat runs more consistent but does not guarantee identical output — the first run after a model loads often differs, and parallel math, hardware, quantization, or an Ollama/llama.cpp update can all change the result."
      >
        <Input
          type="text"
          inputMode="numeric"
          placeholder="Random"
          value={seedInput.value}
          onChange={seedInput.onChange}
          onBlur={seedInput.onBlur}
          onKeyDown={seedInput.onKeyDown}
        />
      </Field>
    </div>
  );
}
