// Configuration publique (aucun secret ici : la clé publishable est faite pour être distribuée).
export const SUPABASE_URL = "https://qwjsryjrkwbfibavqici.supabase.co";
export const SUPABASE_KEY = "sb_publishable_SEmlqQiGgsxgHpOmTIYddQ_0ovIWr_D";

export const SITE_URL = "https://barapics.com";
export const ALIEDGE_PAGE = "https://ivanbara.com/aliedge";
export const BUY_URL = ALIEDGE_PAGE;
export const PRIVACY_URL = "https://ivanbara.com/aliedge/confidentialite";
// ?from=aliedge : la page indique de revenir dans AliEdge au lieu d'ouvrir Barapics.
export const RESET_URL = `${SITE_URL}/reset-password?from=aliedge`;
export const BARAPICS_URL = `${SITE_URL}/app`;
export const WAREHOUSE_URL = "https://ivanbara.com/warehouse/";
export const SKOOL_URL = "https://www.skool.com/vinteddrop-accompagnement-5463/about";

export const MARKETS = {
  fr: { host: "www.vinted.fr", label: "France", currency: "EUR" },
  be: { host: "www.vinted.be", label: "Belgique", currency: "EUR" },
  de: { host: "www.vinted.de", label: "Allemagne", currency: "EUR" },
  es: { host: "www.vinted.es", label: "Espagne", currency: "EUR" },
  it: { host: "www.vinted.it", label: "Italie", currency: "EUR" },
  nl: { host: "www.vinted.nl", label: "Pays-Bas", currency: "EUR" },
  pt: { host: "www.vinted.pt", label: "Portugal", currency: "EUR" },
  lu: { host: "www.vinted.lu", label: "Luxembourg", currency: "EUR" },
  at: { host: "www.vinted.at", label: "Autriche", currency: "EUR" },
  pl: { host: "www.vinted.pl", label: "Pologne", currency: "PLN" },
  uk: { host: "www.vinted.co.uk", label: "Royaume-Uni", currency: "GBP" },
};

export const DEFAULT_SETTINGS = {
  market: "fr",
  condition: "all",          // all | new | very_good
  costPerSale: 0.5,          // emballage, étiquette… (€ par vente)
  shareAnalyses: true,       // chaque analyse enrichit le catalogue communautaire
  shareSales: null,          // partager le prix de mes ventes, sans mon nom (null : pas encore demandé ; jamais activé sans accord)
  shareLikes: true,          // les annonces mises en favori sur Vinted enrichissent la base commune (sans l'identité du membre)
  showPill: true,            // bouton flottant sur les fiches produit
  autoSupplier: true,
  sellAddress: "",
  lbcCity: "Paris",          // ville des annonces déposées sur Leboncoin avec AliEdge (réglable dans Réglages et sur la page web)
  postSound: true,           // petite clochette discrète quand il ne reste qu'à cliquer sur « Publier » (désactivable dans Réglages)
  affiliateLinks: true,      // liens partenaires AliExpress/Temu/Shein au clic sur un lien fournisseur dans AliEdge (même prix, désactivable)
  depop: true,               // Depop activé (si l'accès à depop.com est accordé)
  facebook: true,
  lbcRelance: true,         // bouton « Relancer les offres » sur la messagerie Leboncoin (le membre envoie chaque relance)
  fbRelance: true,          // bouton « Relancer » sur les messages Facebook (le membre envoie chaque relance lui-même)            // effectif seulement après l'accès à facebook.com accordé (Compte)
  autoPublish_beebs: false,  // publication automatique quand tout est rempli (à cocher soi-même)
  autoPublish_opla: false,           // adresse demandée par certains sites de revente (Beebs…), jamais envoyée à AliEdge        // produits des recherches AliExpress/Temu/Shein ajoutés automatiquement au catalogue
  opla: true,                // Opla activé (si l'accès à opla.co est accordé)
  beebs: true,               // Beebs activé (si l'accès à beebs.app est accordé)
  lbc: true,                 // Leboncoin activé (lecture des pages ouvertes, boutons sur les annonces)
};
