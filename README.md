# Visite 3D — Data center & protection contre la foudre

Visite technique interactive en français, à l'échelle (1 unité Three.js = 1 m). La scène est créée procéduralement : aucun modèle distant, compte de service ou téléchargement d'asset n'est requis.

## Prérequis

- Node.js 20.19+ ou 22.12+
- npm

## Installer et lancer

```powershell
npm install
npm run dev
```

Ouvrir l'URL locale indiquée par Vite. Les commandes de production sont :

```powershell
npm run build
npm run preview
```

## Publier

`npm run build` produit le site statique dans `dist/`. Il est prêt pour Netlify (commande de build `npm run build`, dossier de publication `dist`) ou GitHub Pages. Pour un dépôt GitHub Pages servi sous un sous-chemin, définir `base` dans `vite.config.ts` avant le build.

## Utilisation

- Orbiter : glisser ; zoomer : molette ou pincement ; sélectionner un équipement : clic.
- Choisir une étape de visite, une couche, la qualité SD/MD/HD ou le mode coupe.
- Lancer une simulation d'impact et cocher « Sans protection » pour visualiser le scénario comparatif.
- Clavier : Tab pour les commandes, Entrée/Espace pour les activer.

La page `fallback.html` fournit les fiches principales sans WebGL. Les données descriptives sont dans `public/data/equipment.json`.

## Contenu technique

- Enveloppe : 30 × 20 × 8 m ; six baies serveurs ; cinq groupes de climatisation.
- PDA de 5 m au centre du toit, pointe à +13 m, ΔT = 30 µs ; niveau I ; rayons de protection fournis pour l'étude.
- Deux descentes cuivre nu 50 mm², joints de contrôle protégés, compteur, ceinture enterrée et deux pattes d'oie.
- Transformateur 630 kVA, disjoncteur 4P 1000 A, TGBT, ASI 20 kVA, TD onduleurs, protections T1/T2/T3 et signaux.

La visualisation est pédagogique et ne remplace ni une étude d'exécution ni la vérification d'un professionnel qualifié selon les normes en vigueur. Les rayons du volume PDA sont ceux fournis dans le cahier des charges ; ils ne constituent pas une validation normative du modèle de cône.
