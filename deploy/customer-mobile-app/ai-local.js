// OMECOnnect built-in assistant (works without the Claude AI service).
//
// It works out WHAT the customer is asking (intent), not just which word
// appears, then answers from the app's real screens and the customer's own
// data. English, Filipino and Taglish. "How do I…" questions get steps, not
// a number: "how can I pay my bill in my sub metering?" explains the submeter
// split and how payment works, it does not just repeat the balance.
//
//   window.OMECO_LOCAL_AI.answer(question, customer, context) -> string
//   context: { paymentsEnabled, queueHours: {days, open, close} }
(function () {
  'use strict';

  // ------------------------------------------------------------ helpers
  const peso = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
  };
  const day = (v) => {
    if (!v) return '';
    const d = new Date(String(v).length <= 10 ? `${v}T00:00:00` : v);
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
  };
  const norm = (s) => ` ${String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9ñ₱.\s-]/g, ' ').replace(/\s+/g, ' ')} `;
  const has = (q, word) => q.includes(` ${word} `) || (word.includes(' ') && q.includes(word));
  const count = (q, words) => words.reduce((n, w) => n + (has(q, w) ? 1 : 0), 0);

  // Filipino words that are common in questions (used to answer in Filipino/Taglish).
  const TL = ['ako', 'ko', 'ang', 'ng', 'mga', 'po', 'paano', 'pano', 'magkano', 'kailan', 'saan', 'bakit', 'wala', 'walang', 'kuryente',
    'bayad', 'magbayad', 'babayaran', 'singil', 'yung', 'yong', 'naman', 'kasi', 'ba', 'sa', 'ni', 'nang', 'para', 'hindi', 'di', 'ano', 'anong',
    'nasaan', 'pwede', 'puwede', 'gusto', 'kumusta', 'salamat', 'metro', 'konsumo', 'hatian', 'hati', 'umuupa', 'nawalan', 'brownout', 'tulong'];
  const isTagalog = (q) => count(q, TL) >= 2 || /\b(paano|pano|magkano|kailan|bakit|salamat|kumusta)\b/.test(q);

  const HOW = ['how', 'paano', 'pano', 'steps', 'step', 'tutorial', 'guide', 'procedure', 'process', 'where', 'saan', 'can i', 'pwede', 'puwede', 'paraan', 'way', 'ways'];

  // ------------------------------------------------------------ intents
  // Each intent: words that point to it (EN + TL), a weight, and an answer.
  // The best total score wins; ties go to the one listed first.
  const INTENTS = [
    { id: 'safety', w: 5, words: ['sparking', 'spark', 'sparks', 'fallen wire', 'live wire', 'naputol na kawad', 'kawad', 'nasusunog', 'sunog', 'fire', 'smoke', 'usok', 'electrocuted', 'kinuryente', 'nakuryente', 'electric shock', 'shock', 'emergency', 'pumutok', 'explode', 'exploded'] },
    { id: 'split', w: 3, words: ['submeter', 'submeters', 'sub meter', 'sub-meter', 'submetering', 'sub metering', 'split', 'divide', 'hatian', 'hati', 'paghatian', 'tenant', 'tenants', 'umuupa', 'boarder', 'kahati', 'my share'] },
    { id: 'queue', w: 3, words: ['queue', 'pila', 'pumila', 'queue number', 'get a number', 'numero sa pila', 'now serving', 'my turn', 'office line', 'waiting line'] },
    { id: 'outage', w: 3, words: ['no power', 'walang kuryente', 'brownout', 'blackout', 'outage', 'power interruption', 'nawalan', 'nawala ang kuryente', 'power out', 'black out', 'brown out', 'no electricity', 'restore', 'restored', 'babalik', 'come back', 'power back', 'kailan babalik', 'bumalik ang kuryente', 'power is out', 'power went out'] },
    { id: 'pay', w: 2, words: ['pay', 'paying', 'payment', 'payments', 'bayad', 'magbayad', 'pagbabayad', 'babayaran', 'mabayaran', 'gcash', 'maya', 'online', 'pay online', 'pay now', 'paymongo', 'card'] },
    { id: 'meter', w: 3, words: ['meter reading', 'reading', 'readings', 'basa ng metro', 'metro', 'meter photo', 'photo of meter', 'send reading', 'magbasa'] },
    { id: 'verify', w: 3, words: ['verify', 'verified', 'verification', 'link', 'link account', 'account number', 'pending', 'not verified', 'hindi verified', 'approve', 'approved', 'approval'] },
    { id: 'statement', w: 3, words: ['statement', 'soa', 'statement of account', 'print', 'printed', 'pdf', 'download', 'copy of bill', 'receipt', 'resibo'] },
    { id: 'password', w: 3, words: ['password', 'forgot', 'nakalimutan', 'reset', 'change password', 'palitan ang password', 'cant sign in', 'cannot sign in', 'cant log in', 'login', 'log in', 'sign in'] },
    { id: 'twostep', w: 3, words: ['2-step', 'two-step', 'two step', '2 step', 'authenticator', '2fa', 'mfa', 'google authenticator'] },
    { id: 'notify', w: 2, words: ['notification', 'notifications', 'notify', 'push', 'pop-up', 'popup', 'alerts on my phone', 'turn on alerts'] },
    { id: 'advisory', w: 2, words: ['announcement', 'announcements', 'advisory', 'advisories', 'anunsyo', 'abiso', 'news', 'maintenance', 'schedule', 'scheduled', 'iskedyul', 'interruption schedule', 'alerts'] },
    { id: 'concern', w: 2, words: ['concern', 'concerns', 'complaint', 'complaints', 'reklamo', 'problem', 'problema', 'issue', 'report', 'ireport', 'dispute', 'wrong bill', 'mali ang bill', 'mali', 'tracking'] },
    { id: 'estimate', w: 2, words: ['estimate', 'estimator', 'compute', 'calculate', 'tantya', 'appliance', 'appliances', 'aircon', 'refrigerator', 'ref', 'watts', 'how much will', 'magkano kung'] },
    { id: 'rate', w: 2, words: ['rate', 'rates', 'per kwh', 'price per kwh', 'kada kwh', 'presyo', 'cost per kwh', 'generation charge'] },
    { id: 'usage', w: 2, words: ['kwh', 'usage', 'consumption', 'konsumo', 'nagamit', 'used', 'high bill', 'mataas', 'tumaas', 'bakit mataas', 'why high', 'increase', 'increased', 'compare', 'last month'] },
    { id: 'save', w: 2, words: ['save', 'saving', 'tipid', 'makatipid', 'magtipid', 'lower', 'reduce', 'bawasan', 'bumaba', 'tips'] },
    { id: 'due', w: 2, words: ['due', 'due date', 'deadline', 'kailan', 'last day', 'hanggang kailan', 'disconnection', 'disconnect', 'putol', 'puputulan', 'cut off', 'cutoff', 'late', 'penalty', 'surcharge'] },
    { id: 'balance', w: 2, words: ['balance', 'amount', 'amount due', 'how much', 'magkano', 'total', 'bill', 'bills', 'bayarin', 'utang', 'singil', 'billing'] },
    { id: 'profile', w: 2, words: ['profile', 'address', 'location', 'barangay', 'municipality', 'bayan', 'change name', 'photo', 'picture', 'email', 'mobile number', 'phone number'] },
    { id: 'office', w: 2, words: ['office hours', 'open', 'bukas', 'oras', 'hotline', 'contact', 'call', 'tawag', 'office', 'opisina', 'branch'] },
    { id: 'thanks', w: 2, words: ['thank', 'thanks', 'thank you', 'salamat', 'ty', 'ok', 'okay', 'sige'] },
    { id: 'greet', w: 1, words: ['hi', 'hello', 'hey', 'kumusta', 'kamusta', 'good morning', 'good afternoon', 'good evening', 'magandang umaga', 'help', 'tulong'] },
  ];

  function score(q) {
    // "how much / how many / how long" ask for a number, not for steps.
    const how = count(q.replace(/ how (much|many|long|old) /g, ' '), HOW) > 0;
    const scores = INTENTS.map((it) => {
      let s = count(q, it.words) * it.w;
      // A "how / where / steps" question is about doing something, not about a number.
      if (how && ['balance', 'due', 'usage'].includes(it.id)) s = Math.max(0, s - 2);
      if (how && ['pay', 'split', 'queue', 'meter', 'verify', 'statement', 'password', 'twostep', 'concern', 'estimate', 'notify'].includes(it.id) && s > 0) s += 1;
      return { id: it.id, s };
    }).filter((x) => x.s > 0);
    scores.sort((a, b) => b.s - a.s || INTENTS.findIndex((i) => i.id === a.id) - INTENTS.findIndex((i) => i.id === b.id));
    return { how, scores };
  }

  // ------------------------------------------------------------ answers
  function facts(customer) {
    const bills = (customer && customer.bills) || [];
    const latest = bills[0] || null;
    const prev = bills[1] || null;
    const kwh = latest && Number(latest.consumption_kwh);
    const total = latest && Number(latest.total_amount);
    const perKwh = kwh > 0 && total > 0 ? total / kwh : null;
    const account = customer && customer.account;
    return { bills, latest, prev, kwh, total, perKwh, account, announcements: (customer && customer.announcements) || [] };
  }

  function billLine(f, tl) {
    const b = f.latest;
    if (!b) return '';
    const bal = b.outstanding_balance != null ? b.outstanding_balance : b.total_amount;
    const paid = String(b.status || '').toLowerCase() === 'paid' || Number(bal) === 0;
    if (paid) return tl ? `Bayad na ang huli mong bill${b.billing_month ? ` (${b.billing_month})` : ''}.` : `Your latest bill${b.billing_month ? ` (${b.billing_month})` : ''} is already paid.`;
    return tl
      ? `Ang babayaran mo ngayon ay ${peso(bal)}${b.due_date ? `, hanggang ${day(b.due_date)}` : ''}.`
      : `Your amount due is ${peso(bal)}${b.due_date ? `, due on ${day(b.due_date)}` : ''}.`;
  }

  function hoursText(ctx, tl) {
    const h = ctx && ctx.queueHours;
    if (!h || !h.open || !h.close) return '';
    const names = tl ? ['Linggo', 'Lunes', 'Martes', 'Miyerkules', 'Huwebes', 'Biyernes', 'Sabado'] : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const days = (h.days || []).slice().sort();
    const range = days.length && days.every((d, i) => i === 0 || d === days[i - 1] + 1) ? `${names[days[0]]}–${names[days[days.length - 1]]}` : days.map((d) => names[d]).join(', ');
    const t = (v) => { const [H, M] = String(v).split(':').map(Number); return `${((H + 11) % 12) + 1}:${String(M || 0).padStart(2, '0')} ${H < 12 ? 'AM' : 'PM'}`; };
    return `${range}, ${t(h.open)}–${t(h.close)}`;
  }

  const A = {
    safety: (f, ctx, tl) => tl
      ? 'Delikado ito. Lumayo agad at ilayo ang ibang tao (lalo na ang mga bata). Huwag hawakan ang kawad o anumang nakadikit dito. Tumawag agad sa OMECO o sa emergency (911). Kapag ligtas na, puwede mo rin itong i-report sa Concerns.'
      : 'This is dangerous. Stay away and keep others away (especially children). Do not touch the wire or anything touching it. Call OMECO or emergency services (911) right away. Once you are safe, you can also report it in Concerns.',

    split: (f, ctx, tl, how, q) => {
      const askPay = count(q, INTENTS.find((i) => i.id === 'pay').words) > 0;
      const price = f.perKwh ? (tl
        ? `\n\nSa huli mong bill: ${peso(f.total)} ÷ ${f.kwh} kWh = ${peso(f.perKwh)} kada kWh.`
        : `\n\nFrom your latest bill: ${peso(f.total)} ÷ ${f.kwh} kWh = ${peso(f.perKwh)} per kWh.`) : '';
      const steps = tl
        ? 'Paano hatiin ang bill sa submeter:\n1. Pindutin ang My Bills (katabi ng Amount due sa Home).\n2. Pindutin ang bill na hahatiin.\n3. Sa "Split this bill with submeters", pindutin ang + Add submeter at ilagay ang pangalan at ang dating at bagong basa ng bawat submeter.\n4. Lalabas ang hati ng bawat isa at ang computation: presyo kada kWh = buong bill ÷ kWh ng main meter; bawat submeter = kWh niya × presyo kada kWh; ang may-ari ang bahala sa natitira.\n5. Pindutin ang Share o Print / Save as PDF para maipakita sa submeter ang computation.'
        : 'How to split the bill with submeters:\n1. Tap My Bills (beside the Amount due on Home).\n2. Tap the bill you want to split.\n3. In "Split this bill with submeters", tap + Add submeter and type each submeter\'s name and its previous and present reading.\n4. Each share is shown with the computation: price per kWh = whole bill ÷ main meter kWh; each submeter pays its kWh × price per kWh; the owner pays for the rest.\n5. Tap Share or Print / Save as PDF so the submeter can see the computation.';
      const pay = askPay ? (tl
        ? `\n\nSa pagbabayad: ang OMECO ay may iisang bill para sa main meter, kaya ang may-ari ang nagbabayad ng buong bill sa OMECO${ctx && ctx.paymentsEnabled ? ' (Pay now sa Home, o sa opisina)' : ' sa OMECO office (kumuha ng numero sa My Bills > "Pay at the office")'}. Ang bawat submeter ay nagbabayad ng hati niya sa may-ari; i-tick ang "Paid to the owner" kapag nakabayad na siya.`
        : `\n\nPaying: OMECO bills the main meter only, so the owner pays the whole bill to OMECO${ctx && ctx.paymentsEnabled ? ' (Pay now on Home, or at the office)' : ' at an OMECO office (get a number in My Bills > "Pay at the office")'}. Each submeter pays their share to the owner; tick "Paid to the owner" once they have paid.`) : '';
      return steps + price + pay;
    },

    pay: (f, ctx, tl) => {
      const bill = billLine(f, tl);
      const hours = hoursText(ctx, tl);
      if (ctx && ctx.paymentsEnabled) {
        return tl
          ? `${bill ? `${bill}\n\n` : ''}Paano magbayad:\n1. Sa Home, pindutin ang Pay now.\n2. Piliin kung paano magbabayad at sundin ang payment page.\n3. Pagkatapos, babalik ka sa app at makikita mong bayad na ang bill.\n\nPuwede ka ring magbayad sa OMECO office: kumuha ng numero sa My Bills > "Pay at the office: get a number".`
          : `${bill ? `${bill}\n\n` : ''}How to pay:\n1. On Home, tap Pay now.\n2. Choose how to pay and follow the payment page.\n3. You come back to the app and the bill shows as paid.\n\nYou can also pay at an OMECO office: get a number in My Bills > "Pay at the office: get a number".`;
      }
      return tl
        ? `${bill ? `${bill}\n\n` : ''}Sa ngayon, sa OMECO office nagbabayad. Para hindi na matagal pumila:\n1. Pindutin ang My Bills (katabi ng Amount due sa Home).\n2. Sa "Pay at the office: get a number", piliin ang office at pindutin ang Get a number.\n3. Makikita mo ang "Now serving". May alert kapag 10 na lang bago ka, at kapag ikaw na.\n4. Pumunta sa office at ibigay ang account number mo sa cashier.${hours ? `\n\nOras ng pila: ${hours}.` : ''}`
        : `${bill ? `${bill}\n\n` : ''}For now, bills are paid at an OMECO office. To skip the long wait:\n1. Tap My Bills (beside the Amount due on Home).\n2. In "Pay at the office: get a number", choose the office and tap Get a number.\n3. Watch "Now serving". You get an alert when you are 10 away and when it is your turn.\n4. Go to the office and give your account number to the cashier.${hours ? `\n\nQueue hours: ${hours}.` : ''}`;
    },

    queue: (f, ctx, tl) => {
      const hours = hoursText(ctx, tl);
      return tl
        ? `Paano kumuha ng numero sa pila (Pila):\n1. Pindutin ang My Bills (katabi ng Amount due sa Home).\n2. Sa "Pay at the office: get a number", piliin ang OMECO office.\n3. Pindutin ang Get a number. Isang numero bawat araw.\n4. Makikita mo ang "Now serving" at ilan pa bago ka. May alert kapag 10 na lang bago ka at kapag ikaw na.${hours ? `\n\nBukas ang pila: ${hours}.` : ''}`
        : `How to get a queue number (Pila):\n1. Tap My Bills (beside the Amount due on Home).\n2. In "Pay at the office: get a number", choose the OMECO office.\n3. Tap Get a number. One number per day.\n4. You see "Now serving" and how many are ahead of you. You get an alert when you are 10 away and when it is your turn.${hours ? `\n\nThe queue is open ${hours}.` : ''}`;
    },

    outage: (f, ctx, tl) => {
      const adv = f.announcements.find((a) => /power|outage|interruption|brownout|blackout|maintenance|kuryente/i.test(`${a.title} ${a.category || ''} ${a.content || ''}`));
      const note = adv ? (tl ? `\n\nPinakabagong abiso: "${adv.title}". Tingnan sa Alerts.` : `\n\nLatest advisory: "${adv.title}". See it in Alerts.`) : '';
      return (tl
        ? 'Kung walang kuryente sa inyo:\n1. Sa Home, pindutin ang Report no power (isang pindot lang).\n2. Kung marami na ang nag-report sa bayan ninyo, isasama ang report mo roon para iisang abiso ang makuha mo.\n3. Makakatanggap ka ng alert kapag naibalik na ang kuryente.\n\nKung may kawad na naputol o nag-i-spark, lumayo at tumawag agad sa OMECO.'
        : 'If you have no power:\n1. On Home, tap Report no power (one tap).\n2. If others in your town already reported it, your report is added to theirs, so you get the same updates.\n3. You get an alert when the power is restored.\n\nIf a wire is down or sparking, stay away and call OMECO right away.') + note;
    },

    meter: (f, ctx, tl) => tl
      ? 'Paano magpadala ng basa ng metro:\n1. Pindutin ang My Bills (katabi ng Amount due sa Home).\n2. Sa "Send your meter reading", ilagay ang basa (kWh) at pindutin ang Add meter photo para sa malinaw na litrato ng metro.\n3. Pindutin ang Send reading. Titingnan ito ng OMECO staff at makikita mo ang resulta.'
      : 'How to send your meter reading:\n1. Tap My Bills (beside the Amount due on Home).\n2. In "Send your meter reading", type the reading (kWh) and tap Add meter photo for a clear photo of the meter.\n3. Tap Send reading. OMECO staff review it and you can see the result.',

    verify: (f, ctx, tl, how, q, customer) => {
      const linked = !!(f.account && f.account.account_number);
      const status = linked
        ? (tl ? `Verified na ang account mo (${f.account.account_number}).\n\n` : `Your account (${f.account.account_number}) is already verified.\n\n`)
        : '';
      const loc = customer && customer.municipality && customer.barangay;
      return status + (tl
        ? `Paano ma-verify ang OMECO account:\n1. Sa Profile, siguraduhing kumpleto ang lokasyon mo (bayan at barangay).${loc ? ' (Kumpleto na ito.)' : ''}\n2. Sa "Link your OMECO account", ilagay ang OMECO account number mo.\n3. Pindutin ang Request verification.\n\nKapag kumpleto ang lokasyon at account number, awtomatikong verified. Kung may kulang, hindi ito mave-verify hanggang maidagdag mo.`
        : `How to verify your OMECO account:\n1. In Profile, make sure your location (municipality and barangay) is complete.${loc ? ' (Yours is complete.)' : ''}\n2. In "Link your OMECO account", type your OMECO account number.\n3. Tap Request verification.\n\nWhen both your location and account number are complete, it is verified automatically. If one is missing, it is not verified until you add it.`);
    },

    statement: (f, ctx, tl) => tl
      ? 'Para makita o i-print ang Statement of Account:\n1. Pindutin ang My Bills (katabi ng Amount due sa Home).\n2. Pindutin ang bill.\n3. Pindutin ang View statement (receipt), tapos i-print o i-save bilang PDF.'
      : 'To view or print your Statement of Account:\n1. Tap My Bills (beside the Amount due on Home).\n2. Tap the bill.\n3. Tap View statement (receipt), then print it or save it as PDF.',

    password: (f, ctx, tl) => tl
      ? 'Kung nakalimutan ang password: sa sign-in screen, pindutin ang "Forgot password?", ilagay ang email mo, at buksan ang link na ipapadala sa email para gumawa ng bagong password.'
      : 'If you forgot your password: on the sign-in screen tap "Forgot password?", enter your email, and open the link we email you to set a new password.',

    twostep: (f, ctx, tl) => tl
      ? 'Two-step verification:\n1. Sa Profile, hanapin ang Two-step verification at pindutin ang "Set up authenticator app".\n2. Sa authenticator app (Google o Microsoft Authenticator), pindutin ang + at i-scan ang QR code.\n3. Ilagay ang 6-digit code para matapos.\n\nKung nawala ang phone mo, makipag-ugnayan sa OMECO para ma-reset ito.'
      : 'Two-step verification:\n1. In Profile, find Two-step verification and tap "Set up authenticator app".\n2. In your authenticator app (Google or Microsoft Authenticator), tap + and scan the QR code.\n3. Enter the 6-digit code to finish.\n\nIf you lose your phone, contact OMECO to reset it.',

    notify: (f, ctx, tl) => tl
      ? 'Para makatanggap ng alert sa phone (bill, abiso, pila, at kapag naibalik ang kuryente): sa Home, pindutin ang "Turn on notifications" at piliin ang Allow. Puwede mong subukan gamit ang "Send me a test notification".'
      : 'To get phone alerts (bills, advisories, your queue number, power restored): on Home tap "Turn on notifications" and choose Allow. You can try it with "Send me a test notification".',

    advisory: (f, ctx, tl) => {
      const list = f.announcements.slice(0, 3);
      if (!list.length) return tl ? 'Walang bagong abiso ng OMECO para sa lugar mo ngayon. Lalabas ang mga bago sa Alerts.' : 'There are no new OMECO advisories for your area right now. New ones appear in Alerts.';
      const lines = list.map((a, i) => `${i + 1}. ${a.title}${a.affected_area ? ` (${a.affected_area})` : ''}${a.starts_at ? ` – ${day(a.starts_at)}` : ''}`).join('\n');
      return tl ? `Mga pinakabagong abiso ng OMECO:\n${lines}\n\nBuksan ang Alerts para makita ang buong detalye at ang mga apektadong lugar.` : `Latest OMECO advisories:\n${lines}\n\nOpen Alerts to see the full details and the affected areas.`;
    },

    concern: (f, ctx, tl) => tl
      ? 'Paano mag-report ng concern (hal. maling bill, sirang metro, o ibang problema):\n1. Pindutin ang Concerns sa ibaba.\n2. Piliin ang uri ng concern at isulat ang detalye. Puwede kang maglagay ng hanggang 3 litrato (Add photos).\n3. Pindutin ang Submit concern. Makakakuha ka ng tracking number at makikita mo ang status sa Concerns.'
      : 'How to report a concern (e.g. a wrong bill, a broken meter, or another problem):\n1. Tap Concerns at the bottom.\n2. Choose the type and describe the problem. You can add up to 3 photos (Add photos).\n3. Tap Submit concern. You get a tracking number and can follow the status in Concerns.',

    estimate: (f, ctx, tl) => {
      const rate = f.perKwh ? (tl ? `\n\nBatay sa huli mong bill, mga ${peso(f.perKwh)} kada kWh.` : `\n\nBased on your latest bill, about ${peso(f.perKwh)} per kWh.`) : '';
      return (tl
        ? 'Para tantyahin ang bill mo: sa Home, pindutin ang "Estimate my bill". Puwede mong ilagay ang basa ng metro, ang kWh, o ang mga appliance mo (watts × oras bawat araw). Dito rin puwedeng magdagdag ng submeter para makita ang hati.\n\nFormula: kWh = watts × oras bawat araw × araw ÷ 1000.'
        : 'To estimate your bill: on Home tap "Estimate my bill". You can enter meter readings, kWh, or your appliances (watts × hours per day). You can also add submeters there to see each share.\n\nFormula: kWh = watts × hours per day × days ÷ 1000.') + rate;
    },

    rate: (f, ctx, tl) => f.perKwh
      ? (tl ? `Sa huli mong bill: ${peso(f.total)} ÷ ${f.kwh} kWh = mga ${peso(f.perKwh)} kada kWh (kasama na ang lahat ng singil). Para sa breakdown, pindutin ang bill sa My Bills.` : `From your latest bill: ${peso(f.total)} ÷ ${f.kwh} kWh = about ${peso(f.perKwh)} per kWh (all charges included). For the breakdown, tap the bill in My Bills.`)
      : (tl ? 'Wala pa akong makitang bill para makuwenta ang presyo kada kWh. Kapag may bill na, pindutin ito sa My Bills para makita ang breakdown ng singil.' : 'I cannot see a bill yet to work out the price per kWh. Once you have a bill, tap it in My Bills to see the charge breakdown.'),

    usage: (f, ctx, tl) => {
      if (!f.latest || !(f.kwh >= 0)) return tl ? 'Wala pa akong makitang konsumo sa verified account mo. Kapag may bill na, makikita ito sa My Bills.' : 'I cannot see any consumption for your verified account yet. Once you have a bill, it shows in My Bills.';
      let cmp = '';
      const pk = f.prev && Number(f.prev.consumption_kwh);
      if (pk > 0) {
        const diff = f.kwh - pk;
        const pct = Math.round((Math.abs(diff) / pk) * 100);
        cmp = diff === 0 ? (tl ? ' Pareho ito sa nakaraang bill.' : ' That is the same as your previous bill.')
          : tl ? ` ${diff > 0 ? 'Mas mataas' : 'Mas mababa'} ito nang ${Math.abs(diff)} kWh (${pct}%) kaysa sa nakaraang bill (${pk} kWh).`
            : ` That is ${Math.abs(diff)} kWh (${pct}%) ${diff > 0 ? 'more' : 'less'} than your previous bill (${pk} kWh).`;
      }
      const why = /mataas|tumaas|high|increase|bakit|why/.test(ctx && ctx._q || '') ? (tl
        ? '\n\nKaraniwang dahilan: mas mahabang gamit ng aircon, ref, o electric fan; mas maraming araw sa billing period; o bagong appliance. Kung sa tingin mo mali ang basa, magpadala ng meter reading o mag-report sa Concerns.'
        : '\n\nCommon reasons: longer use of aircon, refrigerator or fans; more days in the billing period; or a new appliance. If you think the reading is wrong, send a meter reading or report it in Concerns.') : '';
      return (tl ? `Ang konsumo mo sa huling bill${f.latest.billing_month ? ` (${f.latest.billing_month})` : ''} ay ${f.kwh} kWh.` : `Your latest bill${f.latest.billing_month ? ` (${f.latest.billing_month})` : ''} shows ${f.kwh} kWh used.`) + cmp + why;
    },

    save: (f, ctx, tl) => tl
      ? 'Mga paraan para makatipid sa kuryente:\n• Aircon sa 24–26°C at linisin ang filter buwan-buwan.\n• Huwag buksan nang madalas ang ref; huwag ilagay ang mainit na pagkain.\n• Bunutin sa saksakan ang charger, TV at iba pa kapag hindi ginagamit.\n• Gumamit ng LED na ilaw.\n• Plantsahin nang sabay-sabay ang mga damit.\n\nGamitin ang "Estimate my bill" sa Home para makita kung aling appliance ang pinakamalaki ang konsumo.'
      : 'Ways to lower your bill:\n• Set the aircon to 24–26°C and clean its filter monthly.\n• Open the refrigerator less often; let hot food cool first.\n• Unplug chargers, TVs and other devices when not in use.\n• Use LED bulbs.\n• Iron clothes in one batch.\n\nUse "Estimate my bill" on Home to see which appliance uses the most.',

    due: (f, ctx, tl) => {
      if (!f.latest) return tl ? 'Wala pa akong makitang bill para sa verified account mo, kaya wala pang due date.' : 'I cannot see a bill for your verified account yet, so there is no due date to show.';
      const line = billLine(f, tl);
      return line + (tl ? '\n\nMagbayad bago ang due date para maiwasan ang surcharge at putol ng serbisyo. May paalala ka ring matatanggap bago ang due date.' : '\n\nPay on or before the due date to avoid a surcharge and disconnection. You also get a reminder before the due date.');
    },

    balance: (f, ctx, tl) => {
      if (!f.latest) return tl ? 'Wala pa akong makitang bill para sa verified account mo. Kung hindi pa naka-link ang account mo, i-link ito sa Profile > "Link your OMECO account".' : 'I cannot see a bill for your verified account yet. If your account is not linked, link it in Profile > "Link your OMECO account".';
      const b = f.latest;
      return billLine(f, tl) + (tl
        ? `\n${b.billing_month ? `Billing month: ${b.billing_month}. ` : ''}${f.kwh >= 0 ? `Konsumo: ${f.kwh} kWh.` : ''}\n\nPindutin ang My Bills para makita ang breakdown ng singil at ang mga nakaraang bill.`
        : `\n${b.billing_month ? `Billing month: ${b.billing_month}. ` : ''}${f.kwh >= 0 ? `Used: ${f.kwh} kWh.` : ''}\n\nTap My Bills to see the charge breakdown and your past bills.`);
    },

    profile: (f, ctx, tl) => tl
      ? 'Sa Profile mo puwedeng palitan ang lokasyon (bayan at barangay), litrato, mga naka-link na account, at privacy settings. Mahalaga ang tamang lokasyon para sa abiso ng brownout sa lugar mo at para sa verification.'
      : 'In Profile you can update your location (municipality and barangay), photo, linked accounts and privacy settings. A correct location matters for power advisories in your area and for verification.',

    office: (f, ctx, tl) => {
      const hours = hoursText(ctx, tl);
      return tl
        ? `${hours ? `Bukas ang pila sa OMECO office: ${hours}. ` : ''}Para hindi matagal maghintay, kumuha ng numero sa My Bills > "Pay at the office: get a number". Para sa mga problema, mag-report sa Concerns para masubaybayan mo ang status.`
        : `${hours ? `The OMECO office queue is open ${hours}. ` : ''}To avoid waiting, get a number in My Bills > "Pay at the office: get a number". For problems, report them in Concerns so you can follow the status.`;
    },

    thanks: (f, ctx, tl) => tl ? 'Walang anuman! May iba ka pa bang tanong tungkol sa bill, bayad, o serbisyo ng OMECO?' : 'You are welcome! Anything else about your bill, payments, or OMECO service?',

    greet: (f, ctx, tl, how, q, customer) => {
      const name = customer && customer.fullName && customer.fullName !== 'Customer' ? ` ${String(customer.fullName).split(' ')[0]}` : '';
      return tl
        ? `Hello${name}! Puwede mo akong tanungin tungkol sa:\n• bill mo at due date\n• paano magbayad at kumuha ng numero sa pila\n• paghahati ng bill sa submeter\n• walang kuryente / abiso ng OMECO\n• pag-verify ng account, meter reading, at concerns`
        : `Hello${name}! You can ask me about:\n• your bill and due date\n• how to pay and get a queue number\n• splitting the bill with submeters\n• no power / OMECO advisories\n• verifying your account, meter readings, and concerns`;
    },
  };

  function fallback(tl) {
    return tl
      ? 'Pasensya, hindi ko masyadong naintindihan ang tanong. Puwede mo bang sabihin sa ibang paraan? Halimbawa:\n• "Magkano ang bill ko?"\n• "Paano magbayad?"\n• "Paano hatiin ang bill sa submeter?"\n• "Walang kuryente sa amin"\n• "Paano i-verify ang account ko?"'
      : 'Sorry, I did not quite get that. Could you ask it another way? For example:\n• "How much is my bill?"\n• "How do I pay?"\n• "How do I split the bill with my submeter?"\n• "We have no power"\n• "How do I verify my account?"';
  }

  // Two intents that answer different parts of one question can be joined.
  const JOINABLE = {
    balance: ['due', 'usage'], due: ['balance'], usage: ['save', 'balance'], outage: ['advisory'], pay: ['queue'], concern: ['meter'],
  };

  function answer(question, customer, context) {
    const q = norm(question);
    const tl = isTagalog(q);
    const ctx = { ...(context || {}), _q: q };
    const f = facts(customer);
    const { how, scores } = score(q);
    if (!scores.length) return fallback(tl);
    const top = scores[0];
    // "pay" + "split" together means paying with submeters: the split answer covers both.
    if (top.id === 'pay' && scores.some((s) => s.id === 'split')) return A.split(f, ctx, tl, how, q, customer);
    let text = A[top.id](f, ctx, tl, how, q, customer);
    const second = scores[1];
    if (second && second.s >= top.s - 1 && (JOINABLE[top.id] || []).includes(second.id)) {
      const extra = A[second.id](f, ctx, tl, how, q, customer);
      if (extra && !text.includes(extra)) text += `\n\n${extra}`;
    }
    return text;
  }

  window.OMECO_LOCAL_AI = { answer, _score: (s) => score(norm(s)) };
})();
