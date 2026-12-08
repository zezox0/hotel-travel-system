// Mobile menu, image fallback, search tabs, confirm dialogs, live price estimates, payment-method toggle.
document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.querySelector('.menu-toggle');
  if (toggle) toggle.addEventListener('click', () => document.querySelector('.nav').classList.toggle('open'));

  document.querySelectorAll('img').forEach((img) => {
    const hide = () => img.classList.add('broken');
    if (img.complete && img.naturalWidth === 0 && img.src) hide();
    img.addEventListener('error', hide);
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== btn.dataset.tab));
  }));

  document.querySelectorAll('form[data-confirm]').forEach((f) => f.addEventListener('submit', (e) => {
    if (!confirm(f.dataset.confirm)) e.preventDefault();
  }));

  // date inputs: checkout must be after checkin
  const ci = document.querySelector('input[name=checkIn]'), co = document.querySelector('input[name=checkOut]');
  if (ci && co) {
    const today = new Date().toISOString().slice(0, 10);
    ci.min = today;
    const sync = () => {
      if (!ci.value) return;
      const d = new Date(ci.value); d.setDate(d.getDate() + 1);
      co.min = d.toISOString().slice(0, 10);
      if (co.value && co.value <= ci.value) co.value = co.min;
    };
    ci.addEventListener('change', sync); sync();
  }

  // live total for trip booking
  document.querySelectorAll('form[data-trip]').forEach((f) => {
    const sel = f.querySelector('[name=scheduleId]'), tr = f.querySelector('[name=travelers]'), out = f.querySelector('[data-total]');
    const calc = () => {
      const opt = sel.selectedOptions[0];
      if (!opt) return;
      const price = +opt.dataset.price || 0;
      tr.max = opt.dataset.seats || 20;
      out.textContent = (price * (+tr.value || 0)).toLocaleString(document.documentElement.lang === 'ar' ? 'ar-EG' : 'en-US');
    };
    sel.addEventListener('change', calc); tr.addEventListener('input', calc); calc();
  });

  // payment method
  const card = document.querySelector('[data-card-fields]');
  document.querySelectorAll('input[name=method]').forEach((r) => r.addEventListener('change', () => {
    if (!card) return;
    const isCard = document.querySelector('input[name=method]:checked').value === 'card';
    card.classList.toggle('hidden', !isCard);
    card.querySelectorAll('input').forEach((i) => { i.required = isCard; });
  }));
  const num = document.querySelector('input[name=card_number]');
  if (num) num.addEventListener('input', () => { num.value = num.value.replace(/\D/g, '').slice(0, 19).replace(/(.{4})/g, '$1 ').trim(); });
  const exp = document.querySelector('input[name=card_expiry]');
  if (exp) exp.addEventListener('input', () => { const v = exp.value.replace(/\D/g, '').slice(0, 4); exp.value = v.length > 2 ? v.slice(0, 2) + '/' + v.slice(2) : v; });
});
