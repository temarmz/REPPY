import { useRef, useState } from 'react';
import { previewDrafts, previewLocalPlans, restoreDrafts } from './legacy-drafts';
import type { DemoState } from './reppy-data';
import type { AuthProfile } from './reppy-auth';
import { ActionButton, FormError, Input } from './ui/controls';
import { Page, PageTitle, Paragraph } from './ui/elements';
import { go } from './navigation';

// One-time recovery for earlier versions of the site. No uploads or server writes.
export default function RestoreDrafts({ data, account }: { data: DemoState; account: AuthProfile }) {
  const [preview, setPreview] = useState<ReturnType<typeof previewDrafts> | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  function findPlans() {
    setError('');
    setPreview(null);
    try {
      setPreview(previewLocalPlans(account.id, data, window.localStorage));
    } catch { setError('Браузер не разрешил прочитать локальные черновики.'); }
  }
  async function select(file?: File) {
    setPreview(null);
    setError('');
    if (!file) return;
    setReading(true);
    try {
      if (file.size > 16 * 1024 * 1024) return setError('Размер файла превышает 16 МБ.');
      setPreview(previewDrafts(await file.text(), account.id, data, window.localStorage));
    } catch { setError('Не удалось прочитать файл. Выбери экспорт черновиков REPPY в формате JSON.'); }
    finally { setReading(false); }
  }
  function restore() {
    if (!preview) return;
    try {
      setCount(restoreDrafts(preview.items, window.localStorage));
      setError('');
    } catch { setError('Не все черновики поместились. Освободи место и повтори импорт.'); }
  }
  return <Page className="system-state-screen">
    <PageTitle>Перенос черновиков</PageTitle>
    <Paragraph>{account.displayName} · {account.role === 'trainer' ? 'Тренер' : 'Ученик'}</Paragraph>
    {count === null ? <>
      <Paragraph>{account.role === 'trainer'
        ? 'Найди старые планы на этом устройстве или выбери файл с прежнего сайта REPPY. Из файла можно перенести планы, приглашения и отзывы.'
        : 'Выбери файл с прежнего сайта REPPY, чтобы перенести черновики отзывов.'} Текущие черновики сохранятся.</Paragraph>
      <Paragraph>Данные останутся в браузере. Заметки, платежи и незавершённые тренировки автоматически не переносятся.</Paragraph>
      <Input type="file" ref={input} hidden accept=".json,application/json" aria-label="Файл с черновиками" onChange={event => {
        void select(event.target.files?.[0]);
        event.target.value = '';
      }} />
      {account.role === 'trainer' && <ActionButton variant="secondary" disabled={reading} onClick={findPlans}>Найти планы в браузере</ActionButton>}
      <ActionButton variant="secondary" disabled={reading} onClick={() => input.current?.click()}>{reading ? 'Читаем файл…' : 'Выбрать файл'}</ActionButton>
      {preview && <Paragraph role="status">{preview.items.length
        ? `Можно перенести — ${preview.items.length}.${preview.skipped ? ' Пропущено — ' + preview.skipped + '.' : ''}`
        : 'Подходящих черновиков нет. Проверь аккаунт или выбери другой файл.'}</Paragraph>}
      {preview && preview.skipped > 0 && <Paragraph>Пропущенные записи остаются в файле. Среди них могут быть дубликаты, устаревшие формы и записи другого аккаунта.</Paragraph>}
      {error && <FormError>{error}</FormError>}
      <ActionButton icon="check" disabled={!preview?.items.length} onClick={restore}>Перенести в этот аккаунт</ActionButton>
    </> : <Paragraph role="status">Перенесено — {count}. Открой нужную форму и проверь данные перед сохранением.</Paragraph>}
    <ActionButton variant="secondary" onClick={() => go('/' + data.role, true)}>На главную</ActionButton>
  </Page>;
}
