// Only projected native offers are actionable. Drafts belong to this mounted card, never storage.
import { useLayoutEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import type {
  NativeChoiceAnswer,
  PendingChoice,
  PendingInputField,
  PendingPermissionScope,
  PendingRequest,
} from '@/protocol';
import { useSession, useSessionValue } from '@/session';
import { Button, makeStyles, Txt } from '@/ui';

const useStyles = makeStyles((t) => ({
  card: {
    gap: t.space[3],
    paddingHorizontal: t.space[4],
    paddingVertical: t.space[3],
    borderRadius: t.radius.card,
    backgroundColor: t.colors.raised,
    borderWidth: t.phone.size.hairline,
    borderColor: t.colors.border,
  },
  fields: { gap: t.space[2] },
  field: {
    minHeight: t.phone.size.touch,
    color: t.colors.text,
    backgroundColor: t.colors.bg,
    borderColor: t.colors.borderStrong,
    borderWidth: t.phone.size.hairline,
    borderRadius: t.radius.control,
    padding: t.space[3],
  },
}));
const states: Record<string, string> = {
  pending: 'Needs your answer',
  claimed: 'Answer being checked',
  answered_awaiting_native: 'Answer sent; waiting for the agent',
  uncertain: 'Delivery uncertain',
  native_resolved: 'Resolved by the agent',
  cancelled: 'Cancelled',
  process_ended: 'Agent process ended',
  process_unknown: 'Agent process status unknown',
};
const OMIT = Symbol('omitted');
type Drafts = Record<string, unknown>;
const pathKey = (path: string[]) => JSON.stringify(path);
function entered(field: PendingInputField, path: string[], draft: Drafts): boolean {
  if (draft[`${pathKey(path)}:present`] === true) return true;
  if (field.type === 'object')
    return (field.fields ?? []).some((child) => entered(child, [...path, child.key], draft));
  const key = pathKey(path);
  if (field.type === 'array') return Number(draft[`${key}:count`] ?? 0) > 0;
  return draft[key] !== undefined;
}
function readField(field: PendingInputField, path: string[], kind: string, draft: Drafts): unknown {
  const key = pathKey(path),
    value = draft[key];
  if (kind === 'questions') {
    const other = draft[`${key}:other`];
    if (typeof other === 'string' && other) return { other };
    const options = Array.isArray(value) ? value : [];
    if (field.required && options.length === 0)
      throw new Error('Complete every required question.');
    return { options };
  }
  if (field.type === 'object') {
    if (!field.required && !entered(field, path, draft)) return OMIT;
    const object: Record<string, unknown> = {};
    for (const child of field.fields ?? []) {
      const val = readField(child, [...path, child.key], kind, draft);
      if (val !== OMIT) object[child.key] = val;
    }
    return Object.keys(object).length || field.required || draft[`${key}:present`] === true
      ? object
      : OMIT;
  }
  if (field.type === 'array') {
    const count = Number(draft[`${key}:count`] ?? 0);
    if (!count && !field.required && draft[`${key}:present`] !== true) return OMIT;
    if (count < (field.minItems ?? 0)) throw new Error('Add the required number of items.');
    return Array.from({ length: count }, (_, i) => {
      if (!field.items) throw new Error('Unsupported array.');
      const val = readField(field.items, [...path, String(i)], kind, draft);
      if (val === OMIT) throw new Error('Complete each item.');
      return val;
    });
  }
  if (value === undefined || (value === '' && field.type !== 'string')) {
    if (field.required) throw new Error('Complete every required field.');
    return OMIT;
  }
  if (field.options) return value;
  if (field.type === 'boolean') return value === 'true';
  if (field.type === 'null') return null;
  if (field.type === 'integer' || field.type === 'number') {
    const n = Number(value);
    if (
      !Number.isFinite(n) ||
      (field.type === 'integer' && !Number.isSafeInteger(n)) ||
      (field.minimum != null && n < field.minimum) ||
      (field.maximum != null && n > field.maximum)
    )
      throw new Error('Check the numeric field.');
    return n;
  }
  const str = String(value),
    length = Array.from(str).length;
  if (
    (field.minLength != null && length < field.minLength) ||
    (field.maxLength != null && length > field.maxLength)
  )
    throw new Error('Check the field length.');
  return str;
}
function Scope({ scope }: { scope: PendingPermissionScope | null | undefined }) {
  return (
    <>
      {scope?.entries.map((e, i) => (
        <Txt key={i} kind="small">{`${e.access}: ${e.target} (${e.kind})`}</Txt>
      ))}
      {scope?.legacy_read.map((p, i) => (
        <Txt key={`r${i}`} kind="small">{`read: ${p}`}</Txt>
      ))}
      {scope?.legacy_write.map((p, i) => (
        <Txt key={`w${i}`} kind="small">{`write: ${p}`}</Txt>
      ))}
      {scope?.network_enabled != null ? (
        <Txt kind="small">{`Network: ${scope.network_enabled ? 'enabled' : 'disabled'}`}</Txt>
      ) : null}
      {scope?.glob_scan_max_depth != null ? (
        <Txt kind="small">{`Glob scan depth: ${scope.glob_scan_max_depth}`}</Txt>
      ) : null}
    </>
  );
}
function Field({
  field,
  path,
  kind,
  prefix,
  draft,
  put,
  remove,
  omit,
  disabled,
  depth = 0,
}: {
  field: PendingInputField;
  path: string[];
  kind: string;
  prefix: string;
  draft: Drafts;
  put: (key: string, value: unknown) => void;
  remove: (path: string[], index: number) => void;
  omit: (path: string[]) => void;
  disabled: boolean;
  depth?: number;
}) {
  const styles = useStyles(),
    key = pathKey(path),
    suffix = path.join('.');
  if (depth > 16) return <Txt kind="small">Unsupported form depth</Txt>;
  const options =
    kind === 'questions'
      ? field.options
      : (field.options ??
        (field.type === 'boolean'
          ? [
              { key: 'true', label: 'Yes' },
              { key: 'false', label: 'No' },
            ]
          : field.type === 'null'
            ? [{ key: 'null', label: 'Null' }]
            : null));
  return (
    <View style={styles.fields}>
      <Txt kind="label">{field.label}</Txt>
      {field.description ? <Txt kind="small">{field.description}</Txt> : null}
      {kind !== 'questions' && !field.required && ['object', 'array'].includes(field.type) ? (
        <Button
          testID={`${prefix}.include.${suffix}`}
          label={entered(field, path, draft) ? 'Omit optional value' : 'Include optional value'}
          accessibilityState={{ selected: entered(field, path, draft) }}
          disabled={disabled}
          onPress={() => (entered(field, path, draft) ? omit(path) : put(`${key}:present`, true))}
        />
      ) : null}
      {kind !== 'questions' && field.type === 'object' ? (
        (field.fields ?? []).map((f) => (
          <Field
            key={f.key}
            field={f}
            path={[...path, f.key]}
            kind={kind}
            prefix={prefix}
            draft={draft}
            put={put}
            remove={remove}
            omit={omit}
            disabled={disabled}
            depth={depth + 1}
          />
        ))
      ) : kind !== 'questions' && field.type === 'array' ? (
        <>
          {Array.from({ length: Number(draft[`${key}:count`] ?? 0) }, (_, i) =>
            field.items ? (
              <Field
                key={i}
                field={field.items}
                path={[...path, String(i)]}
                kind={kind}
                prefix={prefix}
                draft={draft}
                put={put}
                remove={remove}
                omit={omit}
                disabled={disabled}
                depth={depth + 1}
              />
            ) : null,
          )}
          <Button
            testID={`${prefix}.add.${suffix}`}
            label="Add item"
            disabled={
              disabled || Number(draft[`${key}:count`] ?? 0) >= Math.min(field.maxItems ?? 64, 64)
            }
            onPress={() => put(`${key}:count`, Number(draft[`${key}:count`] ?? 0) + 1)}
          />
          <Button
            testID={`${prefix}.remove.${suffix}`}
            label="Remove last item"
            disabled={disabled || Number(draft[`${key}:count`] ?? 0) === 0}
            onPress={() => remove(path, Number(draft[`${key}:count`] ?? 0) - 1)}
          />
        </>
      ) : options ? (
        options.map((o) => {
          const selected =
            kind === 'questions'
              ? Array.isArray(draft[key]) && (draft[key] as string[]).includes(o.key)
              : draft[key] === o.key;
          return (
            <Button
              key={o.key}
              testID={`${prefix}.option.${suffix}.${o.key}`}
              label={o.label}
              accessibilityState={{ selected }}
              disabled={disabled}
              onPress={() => {
                if (kind === 'questions') {
                  const list = Array.isArray(draft[key]) ? (draft[key] as string[]) : [];
                  put(
                    key,
                    field.multiple
                      ? selected
                        ? list.filter((k) => k !== o.key)
                        : [...list, o.key]
                      : [o.key],
                  );
                  put(`${key}:other`, '');
                } else put(key, !field.required && selected ? undefined : o.key);
              }}
            />
          );
        })
      ) : (
        <TextInput
          testID={`${prefix}.field.${suffix}`}
          accessibilityLabel={field.label}
          secureTextEntry={field.secret_input}
          autoComplete="off"
          autoCorrect={false}
          value={typeof draft[key] === 'string' ? (draft[key] as string) : ''}
          editable={!disabled}
          onChangeText={(v) => put(key, v === '' ? undefined : v)}
          keyboardType={
            ['number', 'integer'].includes(field.type) ? 'numbers-and-punctuation' : 'default'
          }
          style={styles.field}
        />
      )}
      {kind !== 'questions' &&
      field.type === 'string' &&
      !field.options &&
      (field.minLength ?? 0) === 0 ? (
        <Button
          testID={`${prefix}.empty.${suffix}`}
          label={draft[key] === '' ? 'Omit empty value' : 'Use empty value'}
          accessibilityState={{ selected: draft[key] === '' }}
          disabled={disabled}
          onPress={() => put(key, draft[key] === '' ? undefined : '')}
        />
      ) : null}
      {kind === 'questions' && field.allow_other ? (
        <TextInput
          testID={`${prefix}.other.${suffix}`}
          accessibilityLabel={`${field.label}: Other`}
          secureTextEntry={field.secret_input}
          autoComplete="off"
          autoCorrect={false}
          value={typeof draft[`${key}:other`] === 'string' ? (draft[`${key}:other`] as string) : ''}
          editable={!disabled}
          onChangeText={(v) => {
            put(`${key}:other`, v);
            if (v) put(key, []);
          }}
          style={styles.field}
        />
      ) : null}
    </View>
  );
}
function Card({
  request,
  current,
  cursor,
}: {
  request: PendingRequest;
  current: boolean;
  cursor: number;
}) {
  const session = useSession(),
    styles = useStyles();
  const scope = useSessionValue((s) => s.scope),
    online = useSessionValue((s) => s.connection === 'online');
  const [draft, setDraft] = useState<Drafts>({}),
    [locked, setLocked] = useState(false),
    [status, setStatus] = useState<string | null>(null),
    [reading, setReading] = useState(false),
    [override, setOverride] = useState<{ request: PendingRequest; cursor: number } | null>(null);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const p = override?.request ?? request,
    signature = JSON.stringify(request),
    generation = JSON.stringify(p);
  const latest = useRef({
    request: p,
    signature: generation,
    source: signature,
    current,
    cursor,
    scope,
    online,
  });
  const mounted = useRef(true),
    lock = useRef(false),
    busyRead = useRef(false),
    attempt = useRef(0);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Publish only committed props; retained callbacks consult this state before using their draft.
  useLayoutEffect(() => {
    latest.current = {
      request: p,
      signature: generation,
      source: signature,
      current,
      cursor,
      scope,
      online,
    };
  }, [p, generation, signature, current, cursor, scope, online]);
  const advanceAttempt = () => {
    attempt.current++;
    setRenderAttempt(attempt.current);
  };
  const ready =
    (current || (override !== null && override.cursor >= cursor)) &&
    online &&
    scope === 'full' &&
    p.lifecycle === 'pending' &&
    !locked;
  const prefix = `agent.native.${p.key}`,
    input = p.input;
  const put = (key: string, value: unknown) => {
    advanceAttempt();
    setDraft((before) => ({ ...before, [key]: value }));
  };
  const without = (before: Drafts, path: string[]): Drafts => {
    const leaf = pathKey(path),
      descendants = leaf.slice(0, -1) + ',';
    return Object.fromEntries(
      Object.entries(before).filter(
        ([key]) => key !== leaf && !key.startsWith(`${leaf}:`) && !key.startsWith(descendants),
      ),
    );
  };
  const omit = (path: string[]) => {
    advanceAttempt();
    setDraft((before) => without(before, path));
  };
  const remove = (path: string[], index: number) => {
    advanceAttempt();
    setDraft((before) => ({
      ...without(before, [...path, String(index)]),
      [`${pathKey(path)}:count`]: index,
    }));
  };
  const answer = async (choice: PendingChoice) => {
    const actual = latest.current;
    if (
      !mounted.current ||
      lock.current ||
      actual.source !== signature ||
      actual.signature !== generation ||
      !(actual.current || (override !== null && override.cursor >= actual.cursor)) ||
      attempt.current !== renderAttempt ||
      !ready ||
      !actual.online ||
      actual.scope !== 'full'
    )
      return;
    const payload: NativeChoiceAnswer = { kind: 'choice', choice_key: choice.key };
    try {
      if (choice.effect === 'submit') {
        const input = p.input;
        if (!input) throw new Error('Unsupported form');
        const fields: Record<string, unknown> = {};
        for (const f of input.fields) {
          const value = readField(f, [f.key], input.kind, draft);
          if (value !== OMIT) fields[f.key] = value;
        }
        payload.fields = fields;
      }
    } catch {
      setStatus('Complete the required fields.');
      return;
    }
    advanceAttempt();
    lock.current = true;
    setLocked(true);
    setDraft({});
    setStatus('Answer submitted; waiting for delivery status');
    try {
      const receipt = await session.request('run.request.answer', {
        run_id: p.run_id,
        request_key: p.key,
        revision: p.revision,
        answer: payload,
      });
      if (!mounted.current || latest.current.signature !== generation) return;
      setStatus(
        receipt.request_key !== p.key || receipt.revision !== p.revision
          ? 'Delivery uncertain. Refresh before another answer.'
          : receipt.delivery === 'written'
            ? 'Answer sent; waiting for the agent'
            : receipt.delivery === 'not_written'
              ? 'Answer was not written. Refresh before another answer.'
              : 'Delivery uncertain. Refresh before another answer.',
      );
    } catch {
      if (mounted.current && latest.current.signature === generation)
        setStatus('Delivery uncertain. Refresh before another answer.');
    }
  };
  const refresh = async () => {
    if (!mounted.current || busyRead.current || !latest.current.online) return;
    busyRead.current = true;
    setReading(true);
    try {
      const result = await session.request('run.requests', { run_id: p.run_id });
      const actual = latest.current;
      if (!mounted.current || actual.signature !== generation || result.cursor < actual.cursor)
        return;
      const next = result.requests.find((r) => r.key === p.key && r.run_id === p.run_id);
      if (!next || next.revision < p.revision) {
        setStatus('No longer pending');
        return;
      }
      if (next.revision === p.revision && p.lifecycle !== 'pending' && next.lifecycle === 'pending')
        return;
      advanceAttempt();
      setDraft({});
      setOverride({ request: next, cursor: result.cursor });
      lock.current = next.lifecycle !== 'pending';
      setLocked(lock.current);
      setStatus(null);
    } catch {
      if (mounted.current) setStatus('Unable to refresh. Reconnect and refresh again.');
    } finally {
      busyRead.current = false;
      if (mounted.current) setReading(false);
    }
  };
  return (
    <View testID={prefix} style={styles.card} accessibilityRole="alert">
      <Txt kind="strong">{`${p.agent?.harness ?? 'Agent'} · ${p.family} request`}</Txt>
      <Txt testID={`${prefix}.status`} kind="small" accessibilityLiveRegion="polite">
        {status ?? states[p.lifecycle] ?? 'Unavailable request'}
      </Txt>
      {p.capability ? (
        <Txt kind="small">
          {[p.capability.name, p.capability.kind, p.capability.server].filter(Boolean).join(' · ')}
        </Txt>
      ) : null}
      {p.target ? <Txt kind="mono">{p.target}</Txt> : null}
      {p.reason_code !== 'ready' ? (
        <Txt kind="small">{p.reason_code.replaceAll('_', ' ')}</Txt>
      ) : null}
      {p.default_to_no ? (
        <Txt kind="small">No answer is selected by default. Choose explicitly.</Txt>
      ) : null}
      <Scope scope={p.requested_scope} />
      {scope !== 'full' ? <Txt kind="small">This phone may only watch.</Txt> : null}
      {!online ? <Txt kind="small">Reconnect before answering.</Txt> : null}
      {p.lifecycle === 'pending' && !locked && input
        ? input.fields.map((f) => (
            <Field
              key={f.key}
              field={f}
              path={[f.key]}
              kind={input.kind}
              prefix={prefix}
              draft={draft}
              put={put}
              remove={remove}
              omit={omit}
              disabled={!ready}
            />
          ))
        : null}
      {p.choices?.map((c) => (
        <View key={c.key}>
          <Button
            testID={`${prefix}.choice.${c.key}`}
            label={c.label}
            disabled={!ready}
            onPress={() => void answer(c)}
          />
          {c.scope?.lifetime ? <Txt kind="small">{`Lifetime: ${c.scope.lifetime}`}</Txt> : null}
          {c.scope?.argv ? <Txt kind="mono">{c.scope.argv.join(' ')}</Txt> : null}
          {c.scope?.host ? <Txt kind="small">{`Host: ${c.scope.host}`}</Txt> : null}
          {c.scope?.action ? <Txt kind="small">{`Action: ${c.scope.action}`}</Txt> : null}
          <Scope scope={c.scope?.permissions} />
          {c.scope?.updates ? <Txt kind="mono">{JSON.stringify(c.scope.updates)}</Txt> : null}
        </View>
      ))}
      {locked && p.lifecycle === 'pending' ? (
        <Button
          testID={`${prefix}.refresh`}
          label="Refresh request"
          disabled={!online || reading}
          onPress={() => void refresh()}
        />
      ) : null}
    </View>
  );
}
export function NativeRequestCards({
  runId,
  requests,
}: {
  runId: string;
  requests: readonly PendingRequest[];
}) {
  const current = useSessionValue((s) => s.nativeRequestsCurrent && !s.fromCache),
    cursor = useSessionValue((s) => s.nativeRequestCursor);
  const epoch = useSessionValue((s) => s.nativeRequestEpoch),
    online = useSessionValue((s) => s.connection === 'online'),
    scope = useSessionValue((s) => s.scope);
  return (
    <View>
      {requests
        .filter((p) => p.run_id === runId)
        .map((p) => (
          <Card
            key={JSON.stringify([p, epoch, online, scope])}
            request={p}
            current={current}
            cursor={cursor}
          />
        ))}
    </View>
  );
}
