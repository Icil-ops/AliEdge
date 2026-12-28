# AliEdge

> Une extension Chrome pour revendeurs : sur la page d'un produit, elle dit combien il se revend sur Vinted et ce qu'il reste une fois les frais payés.

**Sur le Chrome Web Store : [AliEdge](https://chromewebstore.google.com/detail/okkbjdadgkjdmdfepgcfeabholbgfafg)** · Page publique : [ivanbara.com/aliedge](https://ivanbara.com/aliedge)

*Cette page s’adresse à tout le monde. Les explications techniques détaillées sont à la fin.*

## Le problème

Un débutant achète souvent un produit « parce qu'il est joli », puis découvre qu'il ne se vend pas, ou qu'il se vend au prix où il l'a payé.

## La solution

AliEdge répond avant l'achat. **C'est comme une étiquette magique posée sur le produit** : elle affiche le prix de revente probable, le bénéfice, et une note sur 100.

## Comment ça marche

![Ce qui se passe quand on clique sur « Analyser »](docs/images/etapes.svg)

<img src="docs/images/analyse.png" width="420" alt="Résultat d’une analyse : +12,60 € de marge par vente, prix conseillé 19,50 €, note 84 sur 100">

*Capture prise pendant les tests, avec un produit d’exemple.*

## La note, expliquée

La note ne regarde pas seulement le bénéfice : un produit très rentable mais que personne n'achète ne vaut rien.

![De quoi est faite la note sur 100 ?](docs/images/note.svg)

## D'où viennent les ventes affichées ?

C'est le point le plus important à comprendre : personne à l'extérieur ne connaît les vraies ventes. AliEdge les déduit, et le dit.

![Comment savoir qu&#x27;un article s&#x27;est vendu ?](docs/images/vente.svg)

## Sous le capot

Une extension Chrome est un petit programme ajouté au navigateur. Celle-ci n'a pas besoin d'être compilée : le code publié est le code lu ici.

![Les pièces de l&#x27;extension](docs/images/pieces.svg)

## Ce qui est bien pensé

- **Le vendeur garde la main.** L'extension peut remplir une annonce sur d'autres sites, mais c'est toujours la personne qui vérifie et clique sur « Publier ».
- **Elle s'arrête devant les contrôles.** Si un site demande une vérification humaine, l'extension se met en pause. Elle ne la contourne pas.
- **Mise en ligne automatique.** Quand une nouvelle version est prête, des tests se lancent tout seuls. S'ils échouent, rien n'est envoyé.

## Petit lexique

| Mot | En clair |
|---|---|
| Extension Chrome | Un petit programme ajouté au navigateur, qui peut afficher des boutons sur les pages. |
| API | Un guichet qui permet à deux logiciels de se parler, sans passer par un écran. |
| IA | Un programme entraîné sur beaucoup d'exemples, capable de rédiger ou de reconnaître une image. Il peut se tromper. |
| Marge et ROI | La marge est le bénéfice en euros. Le ROI compare ce bénéfice à la somme dépensée. |
| Test automatique | Un contrôle que l'ordinateur refait à chaque modification, pour repérer une erreur. |

## Pour les développeurs

<!-- technique -->

Extension Chrome pour revendeurs Vinted : sur une fiche AliExpress, Temu ou Shein, elle dit à combien le produit se revend sur Vinted, la marge réelle et s'il s'est déjà vendu. By Ivan Bara.

### Ce qu'elle fait

- **Analyse** d'une fiche produit (bouton flottant ou panneau latéral) : annonces Vinted comparables, prix conseillé, marge, ROI, score sur 100, seuil de rentabilité.
- **Ventes constatées** : chaque annonce comparable est suivie avec son vendeur. Une fois par heure, l'extension lit le dressing de quelques vendeurs suivis (une requête revérifie toutes leurs annonces) ; les profils ouverts par les membres et un robot serveur complètent.
- **Catalogue** des produits déjà vendus sur Vinted, avec leur source AliExpress / Temu / Shein, ventes 7 j / 30 j et marge estimée.
- **Suivis** : alerte quand le prix Vinted d'un produit bouge de plus de 10 %.
- **Sur Vinted** : bouton « Trouver le fournisseur » (Google Lens, AliExpress, Temu, Shein) sur chaque annonce.
- **Balade SHEIN** : sur une catégorie SHEIN, AliEdge parcourt le catalogue à la place du membre (lentement, rythme « Calme » par défaut), ouvre quelques articles puis revient, et sort des pistes de niches (catégories et mots qui reviennent, bouton « Analyser » vers l'analyse de niche Vinted). Garde-fous : 45 min maximum, 20 articles ouverts par heure, pause nette si SHEIN demande une vérification (la personne la fait elle-même). Code : `src/tour.js` (service worker) et `src/content/tour.js` (page).
- **Leboncoin** (accès facultatif à leboncoin.fr, proposé d'office en un clic à l'ouverture du panneau ; interrupteur dans Compte) : ventes Leboncoin de la même recherche dans chaque analyse ; sur une annonce, « Trouver le fournisseur », relier le produit et « Confier à la warehouse » ; texte d'annonce au format Leboncoin et assistant sur la page de dépôt (remplit les champs, le membre publie lui-même) ; concurrents Leboncoin (republications écartées des ventes, badge « à revoir », rappel hebdo). Sur ses propres annonces Vinted : « Publier aussi sur Leboncoin » (texte, prix et photos repris dans l'assistant de dépôt). Messagerie Leboncoin : réponses toutes prêtes (modifiables dans Compte) et aide à la négociation (marge si l'offre est acceptée, contre-offre conseillée). Résultats Leboncoin : badge sur les produits déjà repérés dans le catalogue (fournisseur, prix Vinted). Catalogue : « Quand publier sur Leboncoin » (heures de dépôt estimées des annonces vendues). Aucune requête automatique vers Leboncoin : AliEdge lit seulement les pages que le membre ouvre. Code : `src/content/harvest-lbc.js`, `lbc-competitors.js`, `lbc-tools.js`.
- **Beebs et Opla** (canaux de vente en plus, accès facultatif à beebs.app / opla.co, interrupteurs dans Compte) : « Publier sur Beebs » et « Publier sur Opla » sur les annonces Vinted du membre (AliEdge ouvre le site, ouvre le formulaire de vente et le remplit, photos comprises ; le membre vérifie et publie lui-même) ; « Reposter sur un autre site » dans Ventes pour reprendre plusieurs annonces Vinted l'une après l'autre ; concurrents suivis dans le navigateur (annonces disparues entre deux visites de la boutique = ventes probables) ; « Trouver le fournisseur » sur les articles (plus de bouton « + Concurrent » sur les sites depuis la 3.8.35 : les concurrents s'ajoutent dans l'onglet Concurrents). Aucune requête automatique vers ces sites. Code : `src/content/xpost.js` (un bloc `SITES` par site) et `CHANNELS` dans `src/background.js`.
- **Barapics** : un clic envoie le titre et les photos du produit au studio photo, sans réimport.

### Comptes et offres

Même compte que Barapics (Supabase, projet « Ivan Bara »). **Gratuit pour le lancement** : tout est ouvert tant que le réglage `aliedge_free` vaut `true` (table `app_settings`). L'offre Pro (Whop avec la métadonnée `plan: aliedge`, admin Barapics, mois Skool) reste prête pour plus tard.

Page publique : https://ivanbara.com/aliedge · Chrome Web Store : https://chromewebstore.google.com/detail/okkbjdadgkjdmdfepgcfeabholbgfafg

Le serveur (tables, fonctions, robot) vit dans le repo Barapics : migration `0017_aliedge.sql`, route `/api/public/aliedge-robot`.

### Langues

Le code est écrit en français. `src/i18n/en.js` traduit à la volée en anglais tout ce qu'AliEdge affiche (panneau, boutons ajoutés sur les sites, badge de la balade) quand Chrome n'est pas en français, ou si le membre choisit « English » dans Compte → Langue. Le texte des sites eux-mêmes n'est jamais touché. Nom et description du store : `_locales/fr` et `_locales/en`. Un texte ajouté au panneau doit aussi être ajouté au dictionnaire anglais (le test e2e relève ce qui reste en français).

### Développement

Aucune compilation : charger le dossier dans `chrome://extensions` (mode développeur → « Charger l'extension non empaquetée »).

```sh
node --test tests/*.test.mjs   # calculs, lecture des pages, Vinted
node tests/e2e.mjs             # extension chargée dans Chromium, sites simulés (Playwright)
./tools/pack.sh                # dist/aliedge-<version>.zip pour le Chrome Web Store
```

### Publication automatique sur le Chrome Web Store

Chaque push sur `main` lance `.github/workflows/store.yml` : tests, paquet, puis envoi et soumission
via l'API Chrome Web Store v2 **si** la version de `manifest.json` est plus récente que celle du store.
Après la revue Google, Chrome met à jour l'extension tout seul chez les utilisateurs.

Pour sortir une version : `node tools/release.mjs patch "notes"` → commit → push sur `main`.

Secrets GitHub requis (Settings → Secrets and variables → Actions) : `CWS_CLIENT_ID`,
`CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`, `CWS_PUBLISHER_ID`. Sans eux, l'étape ne fait rien.
