// La Vuelta landing (ES + EN): lead forms, smooth scroll helpers, "how it is
// verified" opener. All page content lives in the static HTML (SEO); this
// file only adds behaviour.

type Lang = "es" | "en";
const LANG: Lang = document.documentElement.lang.toLowerCase().startsWith("en") ? "en" : "es";

const T = {
  es: {
    required: "Completá este campo.",
    contact: "Poné un WhatsApp (solo números) o un email válido.",
    category: "Elegí un rubro.",
    consent: "Necesitamos tu OK para escribirte.",
    error: "Algo no anduvo. Probá de nuevo en un momento.",
    sending: "Enviando...",
  },
  en: {
    required: "Please fill this in.",
    contact: "Enter a WhatsApp number (digits only) or a valid email.",
    category: "Pick a type of business.",
    consent: "We need your OK before we get in touch.",
    error: "Something went wrong. Please try again in a moment.",
    sending: "Sending...",
  },
}[LANG];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function contactKind(v: string): "email" | "whatsapp" | null {
  const s = v.trim();
  if (EMAIL_RE.test(s)) return "email";
  const digits = s.replace(/[\s()+.-]/g, "");
  if (/^\d{8,15}$/.test(digits)) return "whatsapp";
  return null;
}

// ---------------------------------------------------------------- scroll helpers

function scrollToId(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  history.replaceState(null, "", `#${id}`);
  const first = el.querySelector<HTMLElement>("input:not([type=hidden]):not([tabindex='-1']), select");
  if (first) setTimeout(() => first.focus({ preventScroll: true }), 450);
}

document.querySelectorAll<HTMLAnchorElement>("[data-scroll-to]").forEach((a) => {
  a.addEventListener("click", (e) => {
    const id = a.dataset.scrollTo!;
    const rubro = a.dataset.rubro;
    if (rubro) {
      const sel = document.querySelector<HTMLSelectElement>(`#${id} select[name=category]`);
      if (sel) {
        const opt = Array.from(sel.options).find((o) => o.value === rubro || o.text === rubro);
        if (opt) sel.value = opt.value;
      }
    }
    e.preventDefault();
    scrollToId(id);
  });
});

function openDetails(id: string, scroll = true) {
  const d = document.getElementById(id) as HTMLDetailsElement | null;
  if (!d) return;
  d.open = true;
  if (scroll) d.scrollIntoView({ behavior: "smooth", block: "start" });
  d.classList.remove("flash");
  void d.offsetWidth;
  d.classList.add("flash");
}

document.querySelectorAll<HTMLAnchorElement>("[data-open-details]").forEach((a) => {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    const id = a.dataset.openDetails!;
    openDetails(id);
    history.replaceState(null, "", `#${id}`);
  });
});
if (location.hash === "#como-se-verifica" || location.hash === "#how-to-verify") {
  openDetails(location.hash.slice(1), false);
}

const year = document.getElementById("year");
if (year) year.textContent = String(new Date().getFullYear());

// ---------------------------------------------------------------- lead forms

function setFieldError(field: HTMLElement | null, msg: string | null) {
  if (!field) return;
  field.classList.toggle("invalid", !!msg);
  let err = field.querySelector<HTMLElement>(".err");
  const input = field.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
  if (msg) {
    if (!err) {
      err = document.createElement("span");
      err.className = "err";
      err.id = `${input?.id || Math.random().toString(36).slice(2)}-err`;
      field.appendChild(err);
    }
    err.textContent = msg;
    input?.setAttribute("aria-invalid", "true");
    if (err.id) input?.setAttribute("aria-describedby", err.id);
  } else {
    err?.remove();
    input?.removeAttribute("aria-invalid");
    input?.removeAttribute("aria-describedby");
  }
}

function validate(form: HTMLFormElement): boolean {
  let ok = true;
  let firstBad: HTMLElement | null = null;
  form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(".field input, .field select").forEach((el) => {
    const field = el.closest<HTMLElement>(".field");
    let msg: string | null = null;
    const v = el.value.trim();
    if (el.required && !v) msg = el.tagName === "SELECT" ? T.category : T.required;
    else if (el.name === "contact" && !contactKind(v)) msg = T.contact;
    setFieldError(field, msg);
    if (msg) {
      ok = false;
      firstBad ??= el;
    }
  });
  const consent = form.querySelector<HTMLInputElement>("input[name=consent]")!;
  const cLabel = consent.closest<HTMLElement>(".consent")!;
  cLabel.classList.toggle("invalid", !consent.checked);
  if (!consent.checked) {
    ok = false;
    firstBad ??= consent;
  }
  const errBox = form.querySelector<HTMLElement>(".form-error")!;
  if (!ok) {
    errBox.textContent = !consent.checked && form.querySelectorAll(".field.invalid").length === 0 ? T.consent : "";
    errBox.hidden = !errBox.textContent;
    (firstBad as HTMLElement | null)?.focus();
  }
  return ok;
}

function showSuccess(form: HTMLFormElement, name: string) {
  const success = form.querySelector<HTMLElement>(".form-success")!;
  const slot = success.querySelector<HTMLElement>("[data-name]");
  if (slot) slot.textContent = name ? `, ${name.split(" ")[0]}` : "";
  form.classList.add("done");
  success.hidden = false;
  success.focus();
}

document.querySelectorAll<HTMLFormElement>("form.lead-form").forEach((form) => {
  form.addEventListener("input", (e) => {
    const t = e.target as HTMLElement;
    const field = t.closest<HTMLElement>(".field");
    if (field?.classList.contains("invalid")) setFieldError(field, null);
    if (t.closest(".consent")) t.closest(".consent")!.classList.remove("invalid");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = form.querySelector<HTMLElement>(".form-error")!;
    errBox.hidden = true;
    if (!validate(form)) return;

    const fd = new FormData(form);
    const get = (k: string) => String(fd.get(k) ?? "").trim();
    const type = form.dataset.type as "vecino" | "comercio";
    const contact = get("contact");
    const payload: Record<string, unknown> = {
      type,
      lang: LANG,
      contact,
      contactType: contactKind(contact),
      barrio: get("barrio"),
      consent: true,
      website: get("website"), // honeypot: real people leave this empty
      source: location.pathname,
    };
    if (type === "vecino") payload.name = get("name");
    else {
      payload.business = get("business");
      payload.category = get("category");
      // Invited by another shop (?comercio=<code>): that shop gets featured.
      const ref = new URLSearchParams(location.search).get("comercio");
      if (ref) payload.ref = ref;
    }
    const displayName = type === "vecino" ? get("name") : get("business");

    // Honeypot filled: pretend it worked, send nothing.
    if (get("website")) {
      showSuccess(form, displayName);
      return;
    }

    const btn = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = T.sending;
    try {
      const res = await fetch("/api/lead", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showSuccess(form, displayName);
    } catch (err) {
      console.error("[la-vuelta] lead", err);
      errBox.textContent = T.error;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
});
