import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchWithAuth } from '../../stores/auth';
import { runAction, handleActionError } from '../../lib/runAction';

export default function BackblazeBillingRate({ currencyCode, canWrite }: { currencyCode: string; canWrite: boolean }) {
  const { t } = useTranslation('billing');
  const [price, setPrice] = useState('');
  const [savedCurrency, setSavedCurrency] = useState(currencyCode);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void fetchWithAuth('/partner/backblaze-billing').then(async (res) => {
      if (!res.ok || cancelled) return;
      const body = await res.json();
      if (cancelled) return;
      if (body.data?.pricePerGb) setPrice(String(body.data.pricePerGb));
      if (body.data?.currencyCode) setSavedCurrency(body.data.currencyCode);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const save = async () => {
    try {
      await runAction({
        request: () => fetchWithAuth('/partner/backblaze-billing', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pricePerGb: price }),
        }),
        errorFallback: t('backblazeBilling.saveFailed'),
        successMessage: t('backblazeBilling.saved'),
      });
      setSavedCurrency(currencyCode);
    } catch (err) {
      handleActionError(err, t('backblazeBilling.saveFailed'));
    }
  };

  return (
    <section className="rounded-lg border bg-card p-4" data-testid="backblaze-billing-rate">
      <h2 className="text-sm font-semibold">{t('backblazeBilling.title')}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t('backblazeBilling.help')}</p>
      <label className="mt-3 block text-xs text-muted-foreground" htmlFor="backblaze-price-per-gb">
        {t('backblazeBilling.pricePerGb', { currency: savedCurrency })}
      </label>
      <input
        id="backblaze-price-per-gb"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        disabled={!canWrite || loading}
        inputMode="decimal"
        className="mt-1 h-10 w-40 rounded-md border bg-background px-3 text-sm"
      />
      {canWrite && (
        <button type="button" onClick={() => void save()} className="mt-3 rounded-md border px-3 py-1.5 text-sm" data-testid="backblaze-billing-save">
          {t('backblazeBilling.save')}
        </button>
      )}
    </section>
  );
}
