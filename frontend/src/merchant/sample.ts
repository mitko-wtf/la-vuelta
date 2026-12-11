// Sample data from the merchant mockup (design/merchant-dashboard/app.js):
// La Caña Vermutería, Villa del Parque, on Friday 11/12/2026. Used for the
// "Ver con datos de ejemplo" mode and for cards the API does not cover yet
// (those show an "Ejemplo" tag in real mode).

export const SAMPLE_TODAY = new Date(2026, 11, 11, 19, 40);

// 30 days: Wed 11/11 to Thu 10/12. Closed on Mondays.
export const VISITS = [14, 22, 30, 33, 19, 0, 11, 16, 27, 36, 38, 21, 0, 14, 18, 33, 41, 44, 25, 0, 16, 21, 38, 52, 49, 30, 0, 18, 24, 41];
export const PREV_VISITS = [10, 17, 22, 26, 15, 0, 9, 12, 19, 27, 29, 16, 0, 10, 13, 23, 30, 31, 18, 0, 12, 15, 25, 34, 33, 20, 0, 12, 14, 26];
export const VISITS_START = new Date(2026, 10, 11);

export type SampleCustomer = {
  n: string; lvl: "Vecino" | "Habitué" | "Leyenda del barrio"; v: number; v30: number; t30: number; tw: number;
  last: string; daysAgo: number; how: string; code: string; isNew?: boolean; away?: boolean;
};

export const CUSTOMERS: SampleCustomer[] = [
  { n: "Caro M.", lvl: "Leyenda del barrio", v: 31, v30: 11, t30: 38, tw: 14, last: "Hoy, 19:12", daysAgo: 0, how: "Mesa", code: "4821" },
  { n: "Nacho P.", lvl: "Leyenda del barrio", v: 27, v30: 9, t30: 31, tw: 11, last: "Ayer, 21:40", daysAgo: 1, how: "Vidriera", code: "3907" },
  { n: "Marta G.", lvl: "Habitué", v: 19, v30: 8, t30: 27, tw: 9, last: "Jue 10, 19:05", daysAgo: 1, how: "Vidriera", code: "1170" },
  { n: "Fede R.", lvl: "Habitué", v: 14, v30: 7, t30: 22, tw: 7, last: "Mar 8, 20:30", daysAgo: 3, how: "Instagram", code: "6624" },
  { n: "Sole B.", lvl: "Habitué", v: 12, v30: 6, t30: 20, tw: 6, last: "Vie 4, 22:10", daysAgo: 7, how: "Ruta del vermut", code: "2093" },
  { n: "Don Héctor", lvl: "Habitué", v: 11, v30: 6, t30: 15, tw: 4, last: "Dom 6, 13:20", daysAgo: 5, how: "Volante", code: "5518" },
  { n: "Lu F.", lvl: "Vecino", v: 7, v30: 5, t30: 17, tw: 5, last: "Sáb 5, 20:45", daysAgo: 6, how: "Mesa", code: "7302" },
  { n: "Pato L.", lvl: "Vecino", v: 6, v30: 3, t30: 8, tw: 2, last: "Mié 9, 19:50", daysAgo: 2, how: "Instagram", code: "1544" },
  { n: "Tomi A.", lvl: "Vecino", v: 1, v30: 1, t30: 3, tw: 3, last: "Hoy, 18:55", daysAgo: 0, how: "Ruta del vermut", code: "8840", isNew: true },
  { n: "Vale S.", lvl: "Vecino", v: 1, v30: 1, t30: 1, tw: 1, last: "Hoy, 18:20", daysAgo: 0, how: "Vidriera", code: "9031", isNew: true },
  { n: "Gabi T.", lvl: "Habitué", v: 16, v30: 2, t30: 6, tw: 0, last: "Sáb 28 nov", daysAgo: 13, how: "Mesa", code: "2210" },
  { n: "Rulo M.", lvl: "Habitué", v: 10, v30: 0, t30: 0, tw: 0, last: "Mié 4 nov", daysAgo: 37, how: "Vidriera", code: "3381", away: true },
  { n: "Ceci D.", lvl: "Vecino", v: 3, v30: 0, t30: 0, tw: 0, last: "Lun 9 nov", daysAgo: 32, how: "Instagram", code: "4460", away: true },
  { n: "Ana K.", lvl: "Vecino", v: 2, v30: 0, t30: 0, tw: 0, last: "Dom 1 nov", daysAgo: 40, how: "Volante", code: "6012", away: true },
];

export const ROUTE = [
  { n: "Raro café", s: "Café cultural, a 6 cuadras", v: 12, ico: "coffee" },
  { n: "Verdulería Don Tito", s: "Verdulería, a 3 cuadras", v: 8, ico: "carrot" },
  { n: "Heladería del Parque", s: "Heladería, a 4 cuadras", v: 7, ico: "ice-cream-cone" },
  { n: "Panadería La Espiga", s: "Panadería, a 2 cuadras", v: 6, ico: "croissant" },
];

export const PUSHES = [
  { d: "Jue 10 dic, 16:30", m: "Happy hour hoy de 18 a 20. Vermut de la casa 2x1 y tickets dobles. ¡Te esperamos!", a: "Todos", r: 398, v: 21 },
  { d: "Mar 8 dic, 12:00", m: "Es feriado y estamos abiertos. Hoy los tickets valen doble.", a: "Todos", r: 395, v: 9 },
  { d: "Vie 4 dic, 18:00", m: "Llegó el vermut de la casa nuevo. La primera ronda suma +3 tickets.", a: "Habitués", r: 61, v: 12 },
  { d: "Mar 1 dic, 17:00", m: "Hace rato que no te vemos. Esta semana tu primer vermut suma +5 tickets.", a: "No vienen hace 30 días", r: 74, v: 6 },
];

export type Campaign = {
  name: string; desc: string; when: string; st: "Activa" | "Programada" | "Terminada"; ico: string; tile: string;
  a: [string, number]; b: [string, number | string]; spark?: number[]; shops?: string[]; past?: boolean;
};

export const CAMPAIGNS: Campaign[] = [
  { name: "Tickets dobles los martes", desc: "Todos los martes, todo el día. El ticket del día vale 2.", when: "Desde el 17 nov, sin fecha de fin", st: "Activa", ico: "calendar-heart", tile: "t-sol", a: ["Escaneos generados", 59], b: ["Martes vs. antes", "+38%"], spark: [7, 9, 8, 11, 14, 16, 18] },
  { name: "Happy hour", desc: "Jueves y viernes de 18 a 20. Cada compra suma +2 tickets extra.", when: "Desde el 3 dic al 31 ene", st: "Activa", ico: "wine", tile: "t-tom", a: ["Escaneos generados", 88], b: ["Compras en el horario", 51], spark: [12, 15, 18, 22, 21] },
  { name: "Ruta del vermut", desc: "Con 4 comercios del barrio. Quien pasa por los 5 suma +10 tickets.", when: "Del 1 dic al 31 ene", st: "Activa", ico: "route", tile: "t-cel", a: ["Te trajo vecinos", 118], b: ["Completaron la ruta", 27], shops: ["RC", "DT", "HP", "LE"], spark: [10, 14, 19, 24, 33] },
  { name: "Pasaporte de primavera", desc: "Un sello por visita. Con 5 sellos, un vermut de regalo.", when: "Del 20 oct al 20 nov", st: "Terminada", ico: "flower-2", tile: "t-ok", a: ["Escaneos generados", 212], b: ["Vermuts regalados", 19], spark: [20, 26, 31, 28, 35, 40], past: true },
  { name: "Noche de la Tradición", desc: "Una sola noche con empanadas y tickets triples.", when: "Martes 10 nov", st: "Terminada", ico: "moon-star", tile: "t-azul", a: ["Escaneos generados", 64], b: ["Personas nuevas", 23], spark: [4, 12, 26, 18, 4], past: true },
];

export const TEMPLATES = [
  { t: "Tickets dobles un día", d: "Elegí tu día más flojo y el ticket vale 2.", tag: "#Días flojos", art: "bars", name: "Tickets dobles los miércoles", days: ["mié"], from: "12:00", to: "02:00", extra: 1 },
  { t: "Happy hour", d: "Unas horas con tickets extra por cada compra.", tag: "#Horas flojas", art: "clock", name: "Happy hour de miércoles", days: ["mié"], from: "18:00", to: "20:00", extra: 2 },
  { t: "Te extrañamos", d: "Los que no vienen hace 30 días suman +5 si vuelven.", tag: "#Clientes perdidos", art: "heart", name: "Te extrañamos", days: ["mar", "mié", "jue", "vie", "sáb", "dom"], from: "18:00", to: "02:00", extra: 5 },
  { t: "Ruta con otros comercios", d: "Armá un recorrido con vecinos del barrio. Completarlo suma tickets.", tag: "#Barrio", art: "route", name: "Ruta de la picada", days: ["vie", "sáb", "dom"], from: "12:00", to: "02:00", extra: 10 },
  { t: "Día de lluvia", d: "Si llueve, avisamos solos y cada compra suma +2.", tag: "#Clima", art: "rain", name: "Día de lluvia", days: ["mar", "mié", "jue", "vie", "sáb", "dom"], from: "18:00", to: "23:00", extra: 2 },
];

export const WIDGETS = [
  { t: "Clima y visitas", d: "Cómo te va los días de lluvia o de calor.", tag: "#Planificar", art: "rain" },
  { t: "Horas pico", d: "A qué hora entra más gente, día por día.", tag: "#Operación", art: "bars" },
  { t: "Progreso de la ruta", d: "Cuántos vecinos van por la mitad de la Ruta del vermut.", tag: "#Barrio", art: "route" },
  { t: "Próximo sorteo", d: "Cuántos tickets hay en tu premio y la cuenta regresiva.", tag: "#Sorteos", art: "heart" },
];

export const RAFFLES = [
  { prize: "Picada y vermut para 4", by: "Lo ponés vos", mine: true, tickets: 312, people: 118, yours: "Todos", ico: "utensils-crossed" },
  { prize: "Noche de vermut para 6", by: "Pone Bodega Los Aromos", mine: false, tickets: 1240, people: 402, yours: "186", ico: "wine" },
  { prize: "1 kg de helado por semana, durante un mes", by: "Pone Heladería del Parque", mine: false, tickets: 310, people: 131, yours: "41", ico: "ice-cream-cone" },
];

export const WINNERS = [
  { d: "Jue 10 dic", p: "Picada y vermut para 2", w: "Sofía R.", had: 8, of: 286, got: false },
  { d: "Jue 3 dic", p: "Picada y vermut para 2", w: "Nacho P.", had: 5, of: 241, got: true },
  { d: "Jue 26 nov", p: "2 vermuts de la casa", w: "Gabi T.", had: 12, of: 198, got: true },
  { d: "Jue 19 nov", p: "2 vermuts de la casa", w: "Pato L.", had: 3, of: 160, got: true },
];

export const QRS = [
  { n: "Vidriera", s: "Sticker en la puerta", tot: 142, wk: 18, ico: "store" },
  { n: "Mesas", s: "Cartelito en cada mesa", tot: 118, wk: 17, ico: "utensils" },
  { n: "Instagram", s: "Link en la bio y en historias", tot: 69, wk: 9, ico: "camera" },
  { n: "Volante", s: "En la bolsa de take away", tot: 31, wk: 3, ico: "file-text" },
];

export const ANSWERS = [
  { q: "¿Qué día conviene hacer happy hour?", a: "El martes y el miércoles son tus días más flojos: 18 y 24 visitas esta semana, contra 52 el viernes. Probá un happy hour el miércoles de 18 a 20 con tickets dobles.", cta: ["Armar la campaña", "campanas"] },
  { q: "¿Quiénes no vienen hace un mes?", a: "Son 96 vecinos. 14 eran habitués, como Rulo M., que venía todas las semanas. Mandales un aviso con un empujoncito: \"esta semana tu primer vermut suma +5 tickets\".", cta: ["Mandar el aviso", "aviso"] },
  { q: "¿Cómo me fue esta semana?", a: "Muy bien: 214 escaneos, 16% más que la semana pasada. El viernes fue tu mejor día y la Ruta del vermut te trajo 33 vecinos nuevos. Lo flojo: volvieron un poco menos que antes.", cta: ["Ver clientes", "clientes"] },
];
export const CUSTOM_ANSWER = "Buena pregunta. Con lo que veo: tus mejores horas son de 20 a 22 y la gente que llega por la ruta vuelve más que la que llega por Instagram. ¿Querés que te arme algo con eso?";

export const HOURS: [string, string | null, string?][] = [
  ["Lunes", null], ["Martes", "18:00", "01:00"], ["Miércoles", "18:00", "01:00"], ["Jueves", "18:00", "01:00"],
  ["Viernes", "18:00", "02:00"], ["Sábado", "12:00", "02:00"], ["Domingo", "12:00", "17:00"],
];
