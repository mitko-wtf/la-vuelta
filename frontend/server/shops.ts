// Demo shops on the first route (Villa del Parque) and the barrio question of
// the day. Real shops are added here until onboarding has its own screen.
// Names other than the two prospects are placeholders.

export type Shop = {
  slug: string;
  name: string;
  kind: string;
  address: string;
  /** Double tickets today ("comercio del día"). */
  shopOfTheDay?: boolean;
};

export const SHOPS: Shop[] = [
  { slug: "la-cana", name: "La Caña Vermutería", kind: "Vermutería", address: "Villa del Parque", shopOfTheDay: true },
  { slug: "raro-cafe", name: "Raro café", kind: "Café cultural", address: "Llavallol 2448" },
  { slug: "don-tito", name: "Verdulería Don Tito", kind: "Verdulería", address: "Villa del Parque" },
  { slug: "heladeria-del-parque", name: "Heladería del Parque", kind: "Heladería", address: "Villa del Parque" },
  { slug: "panaderia-la-espiga", name: "Panadería La Espiga", kind: "Panadería", address: "Villa del Parque" },
];

export const shopBySlug = (slug: unknown) => SHOPS.find((s) => s.slug === slug);

export const QUESTIONS = [
  { id: "q1", question: "¿Qué día es el sorteo semanal de La Vuelta?", options: ["Lunes", "Jueves", "Domingo"], answer: 1 },
  { id: "q2", question: "¿Cuántos tickets gratis podés sumar por comercio por día?", options: ["Uno", "Tres", "Diez"], answer: 0 },
  { id: "q3", question: "¿Cuál es el máximo de tickets por persona en un sorteo?", options: ["10", "50", "Sin límite"], answer: 1 },
  { id: "q4", question: "¿A qué hora es el sorteo del jueves?", options: ["18:00", "21:00", "23:00"], answer: 1 },
];
