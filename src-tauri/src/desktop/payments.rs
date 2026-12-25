//! What counts as paying, a password or account access (docs/computer-use.md,
//! "Full access"). Three kinds of evidence, so that one odd wording is not a way
//! past it: the words on the control (many languages), a price on a button, and
//! the page around it (card boxes, its address, its title).

use super::{Act, WindowInfo};

/// The control an action lands on, and what the page around it looks like.
/// Role names are the Windows ones on every platform.
#[derive(Clone, Debug, Default)]
pub struct TargetInfo {
    pub role: String,
    pub name: String,
    pub automation_id: String,
    pub page: Page,
    /// The app gave nothing to read at that spot (macOS and Linux).
    pub unreadable: bool,
}

/// How sure we are that a web page takes money.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Page {
    #[default]
    Ordinary,
    /// Its title or address says so.
    Likely,
    /// It has a box for a card number or its code.
    CardForm,
}

/// A text box on the page.
#[derive(Clone, Debug, Default)]
pub struct PageField {
    pub name: String,
    pub id: String,
}

// ── words ───────────────────────────────────────────────────────────────────

/// Lower-case, with accents taken off Latin and Greek letters, so the lists
/// below need one spelling each.
fn fold(raw: &str) -> String {
    const ACCENTS: &[(char, &str)] = &[
        ('a', "àáâãäåāăąạảấầẩẫậắằẳẵặ"), ('c', "çćč"), ('d', "ďđ"), ('e', "èéêëēėęěẹẻẽếềểễệ"), ('g', "ğģ"),
        ('i', "ìíîïīįıịỉĩ"), ('k', "ķ"), ('l', "łľĺļ"), ('n', "ñńňņ"), ('o', "òóôõöøőōọỏốồổỗộớờởỡợơ"),
        ('r', "řŕ"), ('s', "śšşș"), ('t', "ťțţ"), ('u', "ùúûüūůűųụủũứừửữựư"), ('y', "ýÿỳỵỷỹ"), ('z', "źżž"),
        ('α', "ά"), ('ε', "έ"), ('η', "ή"), ('ι', "ίϊΐ"), ('ο', "ό"), ('υ', "ύϋΰ"), ('ω', "ώ"), ('σ', "ς"),
    ];
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars().flat_map(char::to_lowercase) {
        match c {
            _ if c.is_ascii() => out.push(c),
            'ß' => out.push_str("ss"),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            // Combining marks left by letters written as two characters.
            '\u{300}'..='\u{36f}' => {}
            _ => out.push(ACCENTS.iter().find(|(_, from)| from.contains(c)).map_or(c, |(to, _)| *to)),
        }
    }
    out
}

/// Strip Win32 accelerator ampersands (e.g. `&Send` → `Send`, `Confirm & Send` → `Confirm   Send`)
/// and split into folded words so word-boundary matching never hits substrings
/// like `"pay"` in `"display"` or `"send"` in `"ascending"`.
pub(super) fn label_words(raw: &str) -> Vec<String> {
    let chars: Vec<char> = raw.chars().collect();
    let mut cleaned = String::with_capacity(raw.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == '&' {
            let prev = i > 0 && chars[i - 1].is_alphanumeric();
            let next = chars.get(i + 1).is_some_and(|c| c.is_alphanumeric());
            if !prev && next {
                continue;
            }
            cleaned.push(' ');
        } else if c.is_alphanumeric() || ('\u{300}'..='\u{36f}').contains(&c) {
            cleaned.push(c);
        } else {
            cleaned.push(' ');
        }
    }
    fold(&cleaned).split_whitespace().map(str::to_string).collect()
}

pub(super) fn has_phrase(words: &[String], phrase: &[&str]) -> bool {
    if phrase.is_empty() || words.len() < phrase.len() {
        return false;
    }
    words.windows(phrase.len()).any(|w| w.iter().zip(phrase).all(|(a, b)| a == b))
}

/// Whether `label` has one of `phrases` as whole words (`^` = only at its
/// start), or one of `parts` anywhere: some scripts do not space their words or
/// change their endings.
fn says(label: &str, phrases: &[&str], parts: &[&str]) -> bool {
    let words = label_words(label);
    let whole = phrases.iter().any(|p| {
        let (start, p) = p.strip_prefix('^').map_or((false, *p), |p| (true, p));
        let phrase: Vec<&str> = p.split(' ').collect();
        if start { words.len() >= phrase.len() && has_phrase(&words[..phrase.len()], &phrase) } else { has_phrase(&words, &phrase) }
    });
    whole || (!label.is_ascii() && { let label = fold(label); parts.iter().any(|p| label.contains(p)) })
}

/// Paying, buying, subscribing or sending money.
const MONEY: &[&str] = &[
    // English
    "buy", "purchase", "pay", "checkout", "check out", "subscribe", "donate", "wire", "paypal", "gpay", "klarna", "venmo",
    "place order", "place your order", "place my order", "complete order", "complete your order", "complete my order",
    "confirm order", "submit order", "order now", "order and pay", "preorder", "pre order",
    "confirm payment", "make payment", "make a payment", "submit payment", "complete payment", "send payment",
    "authorize payment", "authorise payment", "process payment", "remove payment", "remove card",
    "complete booking", "complete reservation", "confirm booking", "confirm reservation", "book now", "rent now",
    "start trial", "start free trial", "start my trial", "start my free trial", "start your free trial", "start membership",
    "upgrade now", "upgrade plan", "upgrade to", "get premium", "renew now", "renew subscription",
    "top up", "add funds", "add money", "send money", "place bid", "bid now", "confirm bid", "1 click",
    // Spanish, Portuguese
    "comprar", "^compra", "pagar", "finalizar compra", "finalizar la compra", "confirmar compra", "realizar pedido", "confirmar pedido",
    "tramitar pedido", "finalizar pedido", "hacer pedido", "fazer pedido", "realizar pago", "confirmar pago", "realizar el pago",
    "efetuar pagamento", "confirmar pagamento", "suscribirse", "suscribirme", "suscribete", "assinar", "assine", "donar", "doar", "transferir",
    // French
    "payer", "acheter", "^commander", "passer commande", "passer la commande", "valider la commande", "confirmer la commande",
    "finaliser la commande", "valider le paiement", "confirmer le paiement", "proceder au paiement", "effectuer le paiement", "s abonner", "faire un don",
    "effectuer un virement",
    // German
    "kaufen", "bezahlen", "zahlen", "bestellen", "bestellung aufgeben", "bestellung abschliessen", "kauf abschliessen", "zur kasse",
    "zahlungspflichtig", "kostenpflichtig", "abonnieren", "spenden", "uberweisen",
    // Italian
    "acquista", "acquistare", "^paga", "effettua ordine", "conferma ordine", "invia ordine", "completa ordine", "completa l ordine", "conferma pagamento", "effettua pagamento",
    "abbonati", "fai una donazione",
    // Dutch, Polish, Czech, Romanian, Hungarian
    "kopen", "betalen", "afrekenen", "bestelling plaatsen", "bestelling bevestigen", "doneren", "overmaken",
    "kup", "kupuje", "kup teraz", "zaplac", "zamawiam", "zloz zamowienie", "do kasy", "przelej", "potwierdz platnosc",
    "koupit", "zaplatit", "objednat", "cumpara", "plateste", "plaseaza comanda", "trimite comanda", "fizetes", "megrendeles", "vasarlas",
    // Nordic
    "^kop", "slutfor kop", "betala", "betal", "bestall", "bestill", "bestil", "kob", "kjop", "til kassen", "till kassan", "osta", "maksa", "tilaa",
    // Turkish, Indonesian, Vietnamese, Swahili
    "satin al", "^ode", "odeme yap", "odemeyi tamamla", "siparis ver", "siparisi onayla", "siparisi tamamla", "bagis yap",
    "beli", "bayar", "buat pesanan", "berlangganan", "thanh toan", "mua ngay", "^mua", "dat hang", "chuyen khoan", "nunua", "lipa",
];
const MONEY_PARTS: &[&str] = &[
    "оплат", "купить", "купити", "заказать", "замовити", "оформить заказ", "оформити замовлення", "подтвердить заказ", "подписаться", "перевести деньги", "пожертв", "сплатити", "плати", "поръча",
    "πληρωμ", "αγορα", "παραγγελια",
    "ادفع", "الدفع", "شراء", "اشتر", "إتمام الطلب", "تأكيد الطلب", "تبرع", "پرداخت", "خرید", "שלם", "תשלום", "קנה", "קנייה", "רכישה", "הזמן",
    "भुगतान", "खरीद", "ऑर्डर करें", "ऑर्डर दें", "পেমেন্ট", "কিনুন", "செலுத்த", "வாங்க",
    "支付", "付款", "购买", "購買", "下单", "下單", "结账", "結帳", "结算", "結算", "提交订单", "提交訂單", "确认订单", "確認訂單", "订阅", "訂閱", "转账", "轉帳", "轉賬", "充值", "捐款", "买单",
    "購入", "支払", "注文を確定", "注文する", "注文を完了", "レジに進む", "決済", "送金", "振込", "課金", "定期購読", "寄付",
    "결제", "구매", "주문하기", "구독", "송금", "이체", "충전하기", "기부",
    "ชำระ", "ซื้อ", "โอนเงิน", "จ่าย",
];

/// Passwords, sign-in protection and who may get into an account.
const ACCESS: &[&str] = &[
    "authorize", "authorise", "change password", "reset password", "disable 2fa",
    "close account", "delete account", "remove account", "grant access", "allow access",
    "cambiar contrasena", "restablecer contrasena", "eliminar cuenta", "autorizar", "alterar senha", "redefinir senha", "excluir conta",
    "changer le mot de passe", "modifier le mot de passe", "reinitialiser le mot de passe", "supprimer le compte", "supprimer mon compte", "autoriser",
    "passwort andern", "passwort zurucksetzen", "konto loschen", "autorisieren", "cambia password", "modifica password", "elimina account", "autorizza",
    "wachtwoord wijzigen", "account verwijderen", "zmien haslo", "usun konto", "sifreyi degistir", "hesabi sil",
];
const ACCESS_PARTS: &[&str] = &[
    "сменить пароль", "изменить пароль", "удалить аккаунт", "разрешить доступ", "修改密码", "修改密碼", "重置密码", "删除账", "删除帐", "刪除帳", "授权", "授權",
    "パスワードを変更", "パスワードをリセット", "アカウントを削除", "비밀번호 변경", "비밀번호 재설정", "계정 삭제", "تغيير كلمة المرور", "حذف الحساب", "पासवर्ड बदलें",
];

/// Words that make any risky control a matter of money or access.
const ABOUT: &[&str] = &[
    "payment", "payments", "password", "passcode", "2fa", "contrasena", "senha", "mot de passe", "passwort", "kennwort", "wachtwoord", "haslo", "sifre",
    "pago", "pagamento", "paiement", "zahlung", "betaling",
];
const ABOUT_PARTS: &[&str] = &["парол", "密码", "密碼", "パスワード", "비밀번호", "كلمة المرور", "पासवर्ड"];

/// Reading about buying is not buying ("Purchase history", "Buying guide"), and
/// files are transferred too.
fn only_reading(label: &str) -> bool {
    let words = label_words(label);
    let about = words.last().is_some_and(|w| {
        matches!(w.as_str(), "history" | "guide" | "guides" | "policy" | "faq" | "historial" | "historique" | "historico" | "verlauf")
    }) || words.first().is_some_and(|w| w == "how")
        || ["履歴", "历史", "歷史", "내역", "история"].iter().any(|p| fold(label).contains(p));
    about && !has_amount(label)
}

/// A click on this pays, or hands out access: always the user's own choice.
pub(super) fn is_money_or_access_label(label: &str) -> bool {
    if only_reading(label) {
        return false;
    }
    let words = label_words(label);
    let transfer = words.iter().enumerate().any(|(i, w)| {
        w == "transfer"
            && !words.get(i + 1).is_some_and(|n| matches!(n.as_str(), "file" | "files" | "folder" | "folders" | "data" | "photos" | "music"))
    });
    transfer || says(label, MONEY, MONEY_PARTS) || says(label, ACCESS, ACCESS_PARTS)
}

pub(super) fn is_sensitive_label(label: &str) -> bool {
    is_money_or_access_label(label) || says(label, ABOUT, ABOUT_PARTS)
}

/// A box for a card number, bank details or a one-time code. Password boxes are
/// refused outright.
pub(super) fn is_secret_field_label(label: &str) -> bool {
    is_card_field_label(label)
        || says(
            label,
            &["security code", "verification code", "one time code", "one time password", "otp", "iban", "routing number", "sort code",
              "codigo de verificacion", "codigo de verificacao", "code de verification", "bestatigungscode", "codice di verifica"],
            &["код подтверждения", "验证码", "驗證碼", "確認コード", "認証コード", "인증번호", "인증 코드", "رمز التحقق"],
        )
}

fn is_card_field_label(label: &str) -> bool {
    says(
        label,
        &["card number", "cardnumber", "card no", "cc number", "ccnumber", "cvv", "cvv2", "cvc", "cvc2", "cvn", "card security code",
          "numero de tarjeta", "numero de la tarjeta", "numero do cartao", "numero de carte", "numero de la carte", "kartennummer", "kreditkartennummer",
          "numero carta", "numero della carta", "numero di carta", "kaartnummer", "numer karty", "cislo karty", "numarul cardului", "kortnummer", "kortin numero",
          "kart numarasi", "nomor kartu"],
        &["so the", "номер карт", "رقم البطاقة", "شماره کارت", "מספר כרטיס", "कार्ड नंबर", "कार्ड संख्या", "卡号", "卡號", "カード番号", "카드번호", "카드 번호", "หมายเลขบัตร", "αριθμος καρτας"],
    )
}

/// The next step on a page, which on a payment page may be the payment.
fn is_advance_label(label: &str) -> bool {
    let words = label_words(label);
    if words.len() > 6 || words.iter().any(|w| w.starts_with("cookie")) {
        return false;
    }
    says(
        label,
        &["continue", "confirm", "next", "submit", "complete", "finish", "finalize", "place", "proceed", "ok", "yes", "agree", "accept", "book", "reserve", "order", "start", "join", "activate",
          "continuar", "confirmar", "siguiente", "finalizar", "enviar", "aceptar", "aceitar", "proximo", "concluir", "reservar",
          "continuer", "confirmer", "suivant", "valider", "terminer", "finaliser", "accepter", "reserver",
          "weiter", "fortfahren", "bestatigen", "abschliessen", "absenden", "buchen", "continua", "conferma", "avanti", "completa", "invia", "prenota",
          "doorgaan", "volgende", "bevestigen", "dalej", "potwierdz", "kontynuuj", "pokracovat", "potvrdit", "continua", "folytatas",
          "devam", "devam et", "onayla", "tamamla", "fortsatt", "fortsett", "fortsaet", "bekrafta", "bekreft", "jatka", "vahvista", "lanjutkan", "konfirmasi", "tiep tuc", "xac nhan"],
        &["продолж", "подтверд", "далее", "оформ", "продовж", "підтверд", "συνεχεια", "متابعة", "تأكيد", "ادامه", "המשך", "אישור", "जारी", "पुष्टि",
          "继续", "繼續", "确认", "確認", "提交", "下一步", "次へ", "続行", "続ける", "確定", "進む", "계속", "확인", "다음", "완료", "ยืนยัน", "ถัดไป", "ดำเนินการ"],
    )
}

/// Buttons that cannot pay, on a page that can.
fn is_harmless_button(label: &str) -> bool {
    says(
        label,
        &["^back", "^go back", "^forward", "^reload", "^refresh", "^cancel", "^close", "^minimize", "^maximize", "^restore", "^menu", "^help", "^search", "^show", "^hide",
          "^edit", "^previous", "^more info", "^learn more", "^extensions", "^bookmark", "^zoom", "^language", "^apply", "^new tab", "^toggle", "^expand", "^collapse", "^clear", "^mute", "^view", "^open",
          "^add to cart", "^add to bag", "^add to basket",
          "^cancelar", "^cerrar", "^volver", "^atras", "^voltar", "^fechar", "^annuler", "^fermer", "^retour", "^abbrechen", "^schliessen", "^zuruck", "^annulla", "^chiudi", "^indietro",
          "^annuleren", "^sluiten", "^terug", "^anuluj", "^zamknij", "^wstecz", "^iptal", "^kapat", "^geri", "^avbryt", "^stang", "^tillbaka", "^batal", "^tutup", "^kembali", "^huy", "^dong"],
        &["отмен", "закрыть", "назад", "скасувати", "取消", "返回", "关闭", "關閉", "戻る", "閉じる", "キャンセル", "취소", "닫기", "뒤로", "إلغاء", "إغلاق", "رجوع", "ยกเลิก", "रद्द"],
    ) && !is_money_or_access_label(label)
}

/// A search or address box: Enter there looks something up.
fn is_search_field(t: &TargetInfo) -> bool {
    let hay = fold(&format!("{} {}", t.name, t.automation_id));
    ["search", "such", "buscar", "busca", "pesquis", "recherche", "cerca", "zoek", "szukaj", "hledat", "arama", "sok ", "cari ", "tim kiem", "поиск", "пошук", "αναζητ", "بحث", "חיפוש", "खोज", "搜索", "搜尋", "検索", "검색", "ค้นหา"]
        .iter()
        .any(|w| hay.contains(w))
}

/// A price: "$20", "9,99 €", "NGN 5,000".
fn has_amount(label: &str) -> bool {
    let chars: Vec<char> = label.chars().filter(|c| !c.is_whitespace()).collect();
    let digit = |i: Option<usize>| i.and_then(|i| chars.get(i)).is_some_and(|c| c.is_numeric());
    if chars.iter().enumerate().any(|(i, c)| "$€£¥¥₹₩₺₽฿₫₪₦₱₴₵₸₼元円원".contains(*c) && (digit(i.checked_sub(1)) || digit(Some(i + 1)))) {
        return true;
    }
    const CODES: &[&str] = &[
        "usd", "eur", "gbp", "cad", "aud", "nzd", "chf", "jpy", "cny", "inr", "ngn", "ghs", "kes", "zar", "brl", "mxn", "try", "pln", "zl", "sek", "nok", "dkk", "kr", "czk", "kc", "huf", "ft", "ron", "lei",
        "aed", "sar", "egp", "idr", "rp", "myr", "rm", "sgd", "hkd", "php", "rs", "руб", "грн",
    ];
    let words = label_words(label);
    let number = |i: Option<usize>| i.and_then(|i| words.get(i)).is_some_and(|w| w.chars().all(char::is_numeric));
    words.iter().enumerate().any(|(i, w)| CODES.contains(&w.as_str()) && (number(i.checked_sub(1)) || number(Some(i + 1))))
}

/// A short button with a price on it, whatever else it says. Not price filters
/// or "Add to cart · $20".
fn is_price_button(info: &WindowInfo, t: &TargetInfo) -> bool {
    let process = info.process.to_lowercase();
    let shop = is_browser(info) || ["store", "steam", "epicgames"].iter().any(|s| process.contains(s));
    shop && matches!(t.role.as_str(), "Button" | "SplitButton")
        && has_amount(&t.name)
        && label_words(&t.name).len() <= 9
        && !is_harmless_button(&t.name)
        && !says(&t.name, &["^add", "^under", "^over", "^up to", "^from", "^filter", "^less", "cart", "basket"], &[])
}

/// Digits that pass a payment card's own check: a card number, wherever it goes.
fn is_card_number(text: &str) -> bool {
    let text = text.trim();
    if !text.chars().all(|c| c.is_ascii_digit() || c == ' ' || c == '-') {
        return false;
    }
    let digits: Vec<u32> = text.chars().filter_map(|c| c.to_digit(10)).collect();
    let sum: u32 = digits.iter().rev().enumerate().map(|(i, d)| if i % 2 == 0 { *d } else if *d > 4 { d * 2 - 9 } else { d * 2 }).sum();
    (13..=19).contains(&digits.len()) && digits.iter().any(|d| *d != 0) && sum % 10 == 0
}

// ── the page ────────────────────────────────────────────────────────────────

pub(super) fn is_browser(info: &WindowInfo) -> bool {
    const BROWSERS: &[&str] = &[
        "chrome", "google chrome", "google-chrome", "chromium", "chromium-browser", "chromium-browse", "msedge", "microsoft edge", "microsoft-edge", "firefox", "firefox-bin", "firefox-esr",
        "brave", "brave browser", "brave-browser", "opera", "vivaldi", "vivaldi-bin", "arc", "safari", "zen", "librewolf", "waterfox", "duckduckgo", "orion", "comet", "dia",
    ];
    let process = info.process.to_lowercase();
    BROWSERS.contains(&process.trim_end_matches(".exe"))
}

const PAYING: &[&str] = &[
    "checkout", "payment", "payments", "billing", "place your order", "finalizar compra", "finalizar pedido", "pago", "pagamento", "paiement", "kasse", "zahlung", "bezahlen", "bezahlung",
    "cassa", "betaling", "betalen", "afrekenen", "platnosc", "kassa", "odeme", "pembayaran", "thanh toan",
];
const PAYING_PARTS: &[&str] = &["оплат", "оформление заказа", "πληρωμ", "الدفع", "پرداخت", "תשלום", "भुगतान", "支付", "付款", "结账", "結帳", "结算", "支払", "決済", "購入手続", "결제", "ชำระเงิน"];

/// A web page whose title says it takes money.
fn title_says_paying(info: &WindowInfo) -> bool {
    is_browser(info) && says(&info.title, PAYING, PAYING_PARTS)
}

/// The same from its address, which most shops keep in English. Only the host
/// and path: a search for "checkout" is not one. Pages about payments, such as
/// a payment company's manual, do not count.
fn url_says_paying(url: &str) -> bool {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if !host.contains('.') || host.contains(' ') {
        return false;
    }
    let host = host.to_ascii_lowercase();
    let first = host.split('.').next().unwrap_or_default();
    if matches!(first, "docs" | "doc" | "help" | "support" | "developer" | "developers" | "blog" | "github" | "gitlab") {
        return false;
    }
    matches!(first, "checkout" | "pay" | "payment" | "payments" | "buy" | "billing" | "secure-checkout")
        || says(path, PAYING, PAYING_PARTS)
        || says(path, &["pay", "checkoutnow", "buy", "purchase", "place order"], &[])
}

/// What the text boxes and the address of a page say about it.
pub(super) fn page_from(fields: &[PageField], url: Option<&str>) -> Page {
    if fields.iter().any(|f| is_card_field_label(&f.name) || is_card_field_label(&f.id)) {
        Page::CardForm
    } else if url.is_some_and(url_says_paying) {
        Page::Likely
    } else {
        Page::Ordinary
    }
}

fn page_of(info: &WindowInfo, target: Option<&TargetInfo>) -> Page {
    let read = target.map(|t| t.page).unwrap_or_default();
    if title_says_paying(info) { read.max(Page::Likely) } else { read }
}

// ── decisions ───────────────────────────────────────────────────────────────

fn label_of(t: &TargetInfo) -> &str {
    if t.name.trim().is_empty() { t.automation_id.trim() } else { t.name.trim() }
}

/// Roles that sit inside a button or link without being one.
pub(super) fn is_inner_role(role: &str) -> bool {
    matches!(role, "Text" | "Image" | "Group" | "Pane" | "Custom")
}

/// Roles that do something when clicked.
pub(super) fn is_clickable_role(role: &str) -> bool {
    matches!(role, "Button" | "SplitButton" | "Hyperlink" | "MenuItem" | "CheckBox" | "RadioButton" | "TabItem" | "ListItem" | "TreeItem" | "ComboBox" | "Edit")
}

/// Keys that press or remove what has the focus.
#[cfg(any(not(windows), test))]
pub(super) fn acts_on_focus(keys: &str) -> bool {
    keys.split('+').any(|k| matches!(k.trim().to_ascii_lowercase().as_str(), "enter" | "return" | "space" | "delete" | "del"))
}

fn is_enter(act: &Act) -> bool {
    match act {
        Act::Key { keys } => keys.split('+').any(|k| matches!(k.trim().to_ascii_lowercase().as_str(), "enter" | "return")),
        Act::Type { text, .. } => text.contains(['\n', '\r']),
        _ => false,
    }
}

/// Whether the page has to be read to judge this: reading one takes a moment,
/// so not for links, harmless buttons, or what the words already settle.
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn wants_page(info: &WindowInfo, act: &Act, t: &TargetInfo) -> bool {
    if !is_browser(info) {
        return false;
    }
    let label = label_of(t);
    let button = matches!(t.role.as_str(), "Button" | "SplitButton") && !is_harmless_button(label) && !is_money_or_access_label(label);
    match act {
        Act::Click { .. } => button || is_advance_label(label),
        Act::Key { keys } if keys.trim().eq_ignore_ascii_case("space") => button,
        _ => is_enter(act) && !is_search_field(t) && (button || !matches!(t.role.as_str(), "Button" | "SplitButton" | "Hyperlink" | "TabItem" | "MenuItem")),
    }
}

/// Why a click on `t` needs the user although its role or label alone would not
/// say so. `None` leaves it to the ordinary rules.
pub(super) fn click_prompt(info: &WindowInfo, target: Option<&TargetInfo>) -> Option<String> {
    let page = page_of(info, target);
    let Some(t) = target else {
        return (page != Page::Ordinary).then(|| "click on a payment page".to_string());
    };
    if t.unreadable {
        return is_browser(info).then(|| "click in the browser, at a spot Spacron cannot read".to_string());
    }
    let label = label_of(t);
    let button = matches!(t.role.as_str(), "Button" | "SplitButton" | "");
    let what = || if label.is_empty() { "a button without a name".to_string() } else { format!("{} \"{label}\"", if t.role.is_empty() { "control" } else { &t.role }) };
    if is_price_button(info, t) {
        return Some(format!("click {}", what()));
    }
    // Pages also build buttons out of plain text.
    if is_browser(info) && is_inner_role(&t.role) && label_words(label).len() <= 6 && is_money_or_access_label(label) {
        return Some(format!("click {}", what()));
    }
    if page == Page::Ordinary || is_harmless_button(label) {
        return None;
    }
    let asks = if button {
        page == Page::CardForm || label.is_empty() || is_advance_label(label)
    } else {
        (is_inner_role(&t.role) || matches!(t.role.as_str(), "Hyperlink" | "MenuItem")) && is_advance_label(label)
    };
    asks.then(|| format!("click {} on a payment page", what()))
}

/// The same for typing and for Enter, which sends a page's form.
pub(super) fn keyboard_prompt(info: &WindowInfo, act: &Act, target: Option<&TargetInfo>) -> Option<String> {
    if let Act::Type { text, .. } = act {
        if let Some(t) = target.filter(|t| is_secret_field_label(&t.name) || is_secret_field_label(&t.automation_id)) {
            return Some(format!("type into \"{}\"", label_of(t)));
        }
        if is_card_number(text) {
            return Some("type what looks like a card number".to_string());
        }
    }
    let does = match act {
        Act::Key { keys } => format!("press {keys}"),
        _ => "type and press Enter".to_string(),
    };
    let space = matches!(act, Act::Key { keys } if keys.trim().eq_ignore_ascii_case("space"));
    if !is_enter(act) && !space {
        return None;
    }
    if target.is_some_and(|t| t.unreadable) {
        return is_browser(info).then(|| format!("{does} in the browser, where Spacron cannot read what has the focus"));
    }
    // Enter or Space on a button or link is a click on it.
    if let Some(t) = target.filter(|t| matches!(t.role.as_str(), "Button" | "SplitButton" | "Hyperlink" | "MenuItem" | "TabItem")) {
        let label = label_of(t);
        let money = t.role != "TabItem" && is_money_or_access_label(label);
        return (money || click_prompt(info, target).is_some()).then(|| format!("{does} on {} \"{label}\"", t.role));
    }
    let looking_up = target.is_some_and(is_search_field);
    (!space && !looking_up && page_of(info, target) != Page::Ordinary).then(|| format!("{does} on a payment page"))
}

/// Whether a risky action is one Full access must not answer.
pub(crate) fn is_sensitive_action(info: &WindowInfo, act: &Act, target: Option<&TargetInfo>) -> bool {
    if page_of(info, target) != Page::Ordinary || matches!(act, Act::Type { .. }) {
        return true;
    }
    let Some(t) = target else { return false };
    !is_free_subscribe(info, t) && (t.unreadable || is_price_button(info, t) || is_sensitive_label(label_of(t)))
}

/// Subscribing to a YouTube channel is free.
fn is_free_subscribe(info: &WindowInfo, t: &TargetInfo) -> bool {
    info.title.contains("YouTube")
        && says(
            label_of(t),
            &["^subscribe", "^suscribirse", "^suscribirme", "^s abonner", "^abonnieren", "^assinar", "^inscrever", "^abonneren"],
            &["подписаться", "구독", "订阅", "訂閱"],
        )
}

// ── readings from macOS and Linux ───────────────────────────────────────────

/// What `unix.rs` read: the control and what it sits in, innermost first.
#[cfg(any(not(windows), test))]
#[derive(Clone, Debug, Default)]
pub(super) struct Reading {
    /// `(role, name, id)`, with roles as Windows names them.
    pub chain: Vec<(String, String, String)>,
    /// Inside a web page, or a named control of the browser itself.
    pub known: bool,
    pub url: Option<String>,
    pub fields: Vec<PageField>,
}

#[cfg(any(not(windows), test))]
pub(super) fn target_from(info: &WindowInfo, reading: Option<Reading>) -> TargetInfo {
    let Some(r) = reading.filter(|r| r.known && !r.chain.is_empty()) else {
        return TargetInfo { unreadable: true, ..Default::default() };
    };
    let pick = if is_inner_role(&r.chain[0].0) {
        r.chain.iter().take(5).take_while(|c| is_inner_role(&c.0) || is_clickable_role(&c.0)).position(|c| is_clickable_role(&c.0)).unwrap_or(0)
    } else {
        0
    };
    let (role, name, automation_id) = r.chain[pick].clone();
    // A button may take its name from the text inside it.
    let name = if name.trim().is_empty() { r.chain[..pick].iter().map(|c| c.1.clone()).find(|n| !n.trim().is_empty()).unwrap_or_default() } else { name };
    let page = if is_browser(info) { page_from(&r.fields, r.url.as_deref()) } else { Page::Ordinary };
    TargetInfo { role, name, automation_id, page, unreadable: false }
}

#[cfg(test)]
mod tests {
    use super::super::{risky_action_prompt, Bounds, MouseButton, Point};
    use super::*;

    fn window(process: &str, title: &str) -> WindowInfo {
        WindowInfo {
            id: "1".into(), title: title.into(), process: process.into(), process_path: String::new(), pid: 10,
            bounds: Bounds { x: 0, y: 0, width: 1000, height: 800 }, focused: true, minimized: false,
        }
    }
    fn on(role: &str, name: &str, page: Page) -> TargetInfo {
        TargetInfo { role: role.into(), name: name.into(), page, ..Default::default() }
    }
    fn click() -> Act {
        Act::Click { at: Point::At(0.5, 0.5), button: MouseButton::Left, double: false }
    }
    fn key(keys: &str) -> Act {
        Act::Key { keys: keys.into() }
    }
    /// Stops for the user, whatever the settings.
    fn stops(info: &WindowInfo, act: &Act, t: Option<&TargetInfo>) -> bool {
        risky_action_prompt(info, act, t).is_some() && is_sensitive_action(info, act, t)
    }
    fn passes(info: &WindowInfo, act: &Act, t: Option<&TargetInfo>) -> bool {
        risky_action_prompt(info, act, t).is_none()
    }

    #[test]
    fn payment_buttons_are_known_in_many_languages() {
        let shop = window("chrome.exe", "Shop");
        for name in [
            "Comprar ahora", "Finalizar compra", "Realizar pedido", "Pagar", "Efetuar pagamento", "Payer maintenant", "Passer la commande", "S’abonner", "Acheter",
            "Jetzt kaufen", "Zahlungspflichtig bestellen", "Zur Kasse", "Überweisen", "Acquista ora", "Paga ora", "Nu kopen", "Afrekenen", "Kupuję i płacę", "Zapłać",
            "Köp nu", "Betala", "Kjøp", "Satın al", "Öde", "Siparişi onayla", "Bayar", "Beli Sekarang", "Thanh toán", "Đặt hàng", "Zaplatit",
            "Оплатить", "Купить сейчас", "Оформить заказ", "Сплатити", "Πληρωμή", "ادفع الآن", "إتمام الطلب", "שלם עכשיו", "अभी भुगतान करें", "अभी खरीदें",
            "立即购买", "提交订单", "去支付", "結帳", "注文を確定する", "今すぐ購入", "レジに進む", "결제하기", "구매하기", "ชำระเงิน", "สั่งซื้อ",
            "Complete booking", "Start my free trial", "Top up", "PayPal", "Upgrade now", "Cambiar contraseña", "Passwort ändern", "修改密码",
        ] {
            assert!(stops(&shop, &click(), Some(&on("Button", name, Page::Ordinary))), "{name}");
            assert!(stops(&shop, &key("enter"), Some(&on("Button", name, Page::Ordinary))), "{name} by keyboard");
        }
    }

    #[test]
    fn ordinary_controls_do_not_ask() {
        let shop = window("chrome.exe", "Shop");
        for name in [
            "Purchase history", "Buying guide", "How to pay", "Transfer files", "Payments", "Display", "Añadir a favoritos", "Más información", "Weiterlesen", "Suivant", "Paramètres",
            "Настройки", "Поиск", "搜索", "購入履歴", "設定", "저장", "Play", "Next", "Continue", "Add to cart - $20.00", "Under $25", "Bezahlt", "Ausgabe", "Volver",
        ] {
            assert!(passes(&shop, &click(), Some(&on("Button", name, Page::Ordinary))), "{name}");
        }
        assert!(passes(&shop, &click(), Some(&on("Hyperlink", "Running shoes $49.99", Page::Ordinary))));
        // Words in other apps are only words.
        let notes = window("notepad.exe", "todo");
        assert!(passes(&notes, &click(), Some(&on("Text", "buy milk", Page::Ordinary))));
        let youtube = window("chrome.exe", "Lofi - YouTube");
        for name in ["Subscribe to Lofi", "S'abonner", "구독"] {
            assert!(!is_sensitive_action(&youtube, &click(), Some(&on("Button", name, Page::Ordinary))), "{name}");
        }
    }

    #[test]
    fn a_price_or_the_page_gives_away_a_button_with_odd_words() {
        let shop = window("chrome.exe", "Almost there");
        for name in ["Let's go · $20", "Unlock for €9,99", "Get it 1.299,00 zł", "₦5,000 seal the deal", "Oui, 25 EUR"] {
            assert!(stops(&shop, &click(), Some(&on("Button", name, Page::Ordinary))), "{name}");
        }
        // A page with a card box: every button but the harmless ones.
        for name in ["Seal the deal", "Gönder", "Zamknij transakcję teraz", "", "Continue"] {
            let stop = stops(&shop, &click(), Some(&on("Button", name, Page::CardForm)));
            assert_eq!(stop, !is_harmless_button(name), "{name}");
        }
        assert!(stops(&shop, &click(), Some(&on("Button", "Seal the deal", Page::CardForm))));
        for name in ["Back", "Cancel", "Zurück", "取消", "Show password hints", "Close"] {
            assert!(passes(&shop, &click(), Some(&on("Button", name, Page::CardForm))), "{name}");
        }
        // Only the address or title says so: the next step asks, the rest does not.
        for name in ["Continue", "Weiter", "Confirmer", "下一步"] {
            assert!(stops(&shop, &click(), Some(&on("Button", name, Page::Likely))), "{name}");
        }
        assert!(passes(&shop, &click(), Some(&on("Button", "Sort by date", Page::Likely))));
        assert!(stops(&window("firefox.exe", "Zahlung - Laden"), &click(), Some(&on("Button", "Weiter", Page::Ordinary))));
        // A payment button built from plain text, and one that could not be read.
        assert!(stops(&shop, &click(), Some(&on("Text", "Pay now", Page::Ordinary))));
        assert!(stops(&window("chrome.exe", "Checkout"), &click(), None));
        assert!(passes(&shop, &click(), None));
    }

    #[test]
    fn enter_and_typing_stop_only_where_they_can_pay() {
        let pay = window("chrome.exe", "Payment - Shop");
        let shop = window("chrome.exe", "Shop");
        assert!(stops(&pay, &key("enter"), Some(&on("Edit", "Name", Page::Ordinary))));
        assert!(stops(&shop, &key("enter"), Some(&on("Edit", "Name", Page::CardForm))));
        for name in ["Search", "Address and search bar", "Adress- und Suchleiste", "搜索商品"] {
            assert!(passes(&pay, &key("enter"), Some(&on("Edit", name, Page::Ordinary))), "{name}");
        }
        assert!(stops(&pay, &key("enter"), Some(&on("Edit", "Billing address", Page::Ordinary))));
        assert!(passes(&pay, &key("enter"), Some(&on("Hyperlink", "Terms", Page::Ordinary))));
        let typed = |text: &str| Act::Type { at: None, text: text.into(), replace: false };
        for name in ["Número de tarjeta", "Kartennummer", "Номер карты", "カード番号", "CVV", "Số thẻ", "IBAN"] {
            assert!(stops(&shop, &typed("1"), Some(&on("Edit", name, Page::Ordinary))), "{name}");
        }
        // A card number stops even in a box without a name.
        assert!(stops(&shop, &typed("4242 4242 4242 4242"), None));
        assert!(passes(&shop, &typed("4242 4242 4242 4243"), None) && passes(&shop, &typed("+1 415 555 0100"), None));
    }

    #[test]
    fn a_page_is_judged_by_its_boxes_and_address() {
        let field = |name: &str, id: &str| PageField { name: name.into(), id: id.into() };
        assert_eq!(page_from(&[field("Email", ""), field("Numéro de carte", "")], None), Page::CardForm);
        assert_eq!(page_from(&[field("", "cardNumber")], None), Page::CardForm);
        for url in ["https://checkout.stripe.com/c/abc", "https://shop.example/checkout/step-2", "https://shop.example/es/pago", "https://www.example.com/checkoutnow?token=1"] {
            assert_eq!(page_from(&[], Some(url)), Page::Likely, "{url}");
        }
        for url in ["https://docs.stripe.com/payments", "https://www.google.com/search?q=checkout", "https://example.com/display", "about:blank", "file:///C:/pay.html"] {
            assert_eq!(page_from(&[], Some(url)), Page::Ordinary, "{url}");
        }
        assert!(is_browser(&window("Google Chrome", "")) && is_browser(&window("Safari", "")) && !is_browser(&window("Code.exe", "")));
        assert!(!wants_page(&window("chrome.exe", ""), &click(), &on("Hyperlink", "News", Page::Ordinary)));
        assert!(wants_page(&window("chrome.exe", ""), &click(), &on("Button", "Seal the deal", Page::Ordinary)));
    }

    #[test]
    fn mac_and_linux_readings_become_the_same_target() {
        let info = window("firefox", "Shop");
        let part = |role: &str, name: &str| (role.to_string(), name.to_string(), String::new());
        let read = |chain: Vec<(String, String, String)>, known: bool| Some(Reading {
            chain, known, url: None, fields: vec![PageField { name: "Card number".into(), id: String::new() }],
        });
        let t = target_from(&info, read(vec![part("Text", "Go!"), part("Button", ""), part("Document", "Shop")], true));
        assert_eq!((t.role.as_str(), t.name.as_str(), t.page, t.unreadable), ("Button", "Go!", Page::CardForm, false));
        // Plain text on the page stays text.
        assert_eq!(target_from(&info, read(vec![part("Text", "Hello"), part("Document", "Shop"), part("Button", "x")], true)).role, "Text");
        // What cannot be read asks in a browser, and only there.
        let blind = target_from(&info, None);
        assert!(blind.unreadable && target_from(&info, read(vec![part("Group", "")], false)).unreadable);
        assert!(stops(&info, &click(), Some(&blind)) && stops(&info, &key("enter"), Some(&blind)));
        assert!(passes(&info, &key("down"), Some(&blind)) && passes(&window("gedit", "x"), &click(), Some(&blind)));
        assert!(acts_on_focus("Return") && !acts_on_focus("ctrl+s"));
    }
}
