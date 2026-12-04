# Project Lightning Reworked

Une version retravaillée de **Project Lightning 5.1.0** : nouvelle interface Liquid Glass sur toutes les pages, téléchargements multi-source beaucoup plus rapides, pages Mods et Émulateurs, recommandations, statistiques de jeu, et de nombreuses corrections. Elle s'installe en un clic par-dessus l'application officielle.

*Créé par Adam.*

---

## Installation

1. Télécharge **`Project-Lightning-Reworked-Setup.exe`** dans la section *Releases* (à droite).
2. Double-clique dessus. Si Windows affiche « Windows a protégé votre ordinateur », clique sur **Informations complémentaires**, puis sur **Exécuter quand même** (l'installeur n'est pas signé).
3. Une fenêtre s'ouvre et s'occupe de tout :
   - **tu n'as pas Project Lightning** : elle télécharge l'installeur officiel depuis le GitHub du projet et le lance. Clique sur *Suivant* jusqu'à la fin ;
   - **tu as une version plus ancienne** : elle la met d'abord à jour vers la 5.1.0 officielle ;
   - **tu as la 5.1.0** : elle applique directement Reworked ;
   - **Reworked est déjà installé** : elle te dit que tout est à jour.
4. Project Lightning Reworked se relance.

Si l'application est ouverte, l'installeur propose de la fermer. Tes jeux, ta bibliothèque et tes réglages ne sont pas touchés.

---

## Téléchargements : le multi-source

C'est le plus gros changement. Un même jeu est souvent publié sur plusieurs hébergeurs. L'application les utilise maintenant **tous en même temps**, au lieu d'en prendre un seul. Pour l'activer, coche la case **« Multi-source »** au moment de télécharger.

**Comment ça marche**
- L'application vérifie d'abord que chaque hébergeur sert bien le même fichier : même taille et même empreinte SHA-256 sur trois extraits (début, milieu, fin).
- Le fichier est découpé en tranches de 4 à 8 Mo. Chaque tranche est téléchargée depuis un hébergeur différent, en parallèle, donc les débits s'additionnent.
- On peut utiliser jusqu'à 8 sources et 192 connexions. Le débit de chaque miroir est mesuré avant de commencer, et le plus rapide reçoit le plus de travail.

**Quand un hébergeur flanche**
- Si une tranche reste plus de 10 s sans données, une autre connexion la reprend.
- Chaque tranche est retentée jusqu'à 2 fois sur un autre miroir.
- Une source morte (lien expiré, blocage Cloudflare, redirection) est remplacée par les autres, sans message d'erreur.
- Si un hébergeur répond « trop de requêtes », l'application réduit le nombre de connexions vers lui et s'en souvient pour la fois suivante.

**Ton fichier est contrôlé**
- Chaque octet écrit est vérifié. À la fin, l'application contrôle qu'il ne manque rien et que rien ne se chevauche.
- 8 extraits pris au hasard sont comparés entre les miroirs. S'ils ne correspondent pas, l'extrait est retéléchargé. Si le désaccord persiste, le téléchargement s'arrête plutôt que de te livrer un fichier abîmé.
- Un fichier n'est jamais marqué « terminé » si sa taille n'est pas exactement celle annoncée.

**Pause et coupures**
- **Pause instantanée** : le bouton Pause coupe toutes les connexions en moins de 2 secondes, et plus rien n'est écrit sur le disque.
- L'avancement est enregistré toutes les 2 secondes. Après une pause, une coupure ou un redémarrage, seules les parties manquantes sont redemandées.

**Même avec une seule source, c'est plus rapide**
- Un lien seul est téléchargé sur 16 à 96 connexions en parallèle (6 pour les sites protégés par Cloudflare). Une partie trop lente est redécoupée en cours de route.
- Les archives en plusieurs parties (part01, part02…) se téléchargent jusqu'à 8 à la fois, avec une seule barre de progression.

**Torrent d'abord, hébergeurs en secours**
- Quand un torrent existe, il est essayé en premier. Si personne ne le partage au bout de 45 s, ou s'il est deux fois plus lent que les hébergeurs, l'application bascule toute seule sur les hébergeurs.
- Les liens magnet identiques sont regroupés pour trouver plus de pairs. Deux éditions différentes d'un jeu ne sont jamais mélangées.

**Hébergeurs pris en charge**
- GoFile, Buzzheavier, Rootz, MegaDB, AnkerGames et Catbox.
- Nouveaux : Pixeldrain, FuckingFast et n'importe quel lien direct.
- Le passage de Cloudflare est géré, ainsi que les nouveaux domaines de Buzzheavier et le jeton GoFile quand il a expiré.

**Lien collé**
- Tu peux coller un lien d'hébergeur, un magnet ou l'adresse d'une page de téléchargement. L'application trouve les liens elle-même et garde l'ajout dans ton catalogue.

**Pendant et après le téléchargement**
- La fenêtre **Téléchargements** est en verre, comme le reste de l'application. Elle affiche le nombre de connexions, le débit total, le temps écoulé et un temps restant qui ne saute plus dans tous les sens. Quand un torrent n'a aucun pair, elle le dit au lieu d'afficher « 0 octet ».
- L'extraction est plus rapide (les ZIP sont décompressés en parallèle), la barre ne recule plus, et une extraction 7z bloquée est détectée.
- **L'installation se fait toute seule** : l'application lance le setup, clique sur « Suivant » et « Installer » à ta place (DirectX compris) et choisit ton dossier de jeux. Sur un PC de 8 Go de RAM ou moins, elle coche l'option qui limite la mémoire. Le jeu est ajouté à la bibliothèque même si tu as fermé la fenêtre pendant l'installation.
- Si le jeu est gros et que ton disque principal est un disque dur, il est installé sur ton SSD quand il y a la place.

---

## Toutes les autres nouveautés

### Interface Liquid Glass
- Un vrai effet de verre : les bords courbent la lumière, il y a un reflet et la surface s'éclaire sous la souris. Il se coupe tout seul sur les PC peu puissants ou si tu as réduit la transparence de Windows.
- Une goutte de verre glisse d'un onglet à l'autre avec un petit rebond. Tu peux aussi la faire glisser à la main.
- Le même verre partout : barre d'onglets, cartes, boutons, puces, champs de recherche, panneaux, sur toutes les pages (Accueil, Nexus, Bibliothèque, Mods, Émulateurs, Instant Gaming, Outils, Paramètres).
- Thèmes sombre, clair ou « Système », et niveau de transparence réglable dans **Paramètres › Apparence**.
- Les images trop petites sont affichées plus nettes : l'application demande une plus grande taille, sinon elle agrandit l'image proprement.

### Navigation
- Les pages se préparent en arrière-plan : plus d'écran vide ni de flash quand tu changes d'onglet.
- Recliquer sur l'onglet actif te ramène en haut de la page.
- Un onglet **Outils** regroupe Lightning Tools, Bypass et OnlineFix.

### Accueil
- La page d'accueil met en avant l'actualité du projet, les jeux les plus attendus, les nouveautés populaires, ta liste et tes jeux.
- Chaque carte indique son type et sa date de sortie en clair (« Sort dans 3 jours », « Prévu au 2ᵉ trimestre »…).
- Les bandes-annonces se lisent en plein écran.
- **Ma liste** : tu peux suivre un jeu même s'il n'est pas sur Steam.
- Le contenu est gardé 30 minutes. Hors connexion, l'accueil affiche ta bibliothèque.

### Nexus
- **Recommandé pour toi** : des suggestions selon ton temps de jeu (Steam compris), tes notes, ta liste et les jeux que tu as écartés. Chaque suggestion dit pourquoi elle t'est proposée.
- De nouvelles rangées : **À reprendre**, **Ta pile de jeux** et **Parce que tu viens de regarder…**
- Sur la fiche d'un jeu, tu peux le noter de 1 à 5 étoiles ou cliquer sur « Pas pour moi ».
- **Tendance** montre les sorties des 12 derniers mois, plus toujours les mêmes classiques.
- La page s'affiche tout de suite quand tu y reviens : elle est gardée 6 heures.

### Bibliothèque
- **Continuer** : relance ton dernier jeu en un clic.
- **Statistiques** : heures totales, heures de la semaine, jeu le plus joué, série de jours joués.
- Tri mémorisé : récents, temps de jeu, A-Z, ajout récent, installés d'abord.
- Une pastille « Nouveau » s'affiche sur les jeux ajoutés récemment.
- La recherche comprend les abréviations : « gta 6 » trouve *Grand Theft Auto VI*.
- **Importer tes jeux Steam, Epic et GOG** déjà installés. L'application lit seulement leurs fichiers : aucun compte, aucun mot de passe, rien n'est modifié. Les jeux se lancent par leur store, et un filtre par store est ajouté.
- Tu peux masquer et réafficher n'importe quel jeu, et lui donner des options de lancement (par exemple `-dx12`).
- **Vérifier l'intégrité** d'un jeu : par Steam ou Epic, avec les fichiers .md5 et .sfv fournis, ou en comparant le dossier du jeu à une photo prise juste après l'installation.
- Une pastille de compatibilité (vert, jaune ou rouge) compare ton PC à la configuration demandée par le jeu.

### Mods (nouvelle page)
- Tes jeux sont détectés automatiquement et reliés à leur page Nexus Mods.
- Installe un mod depuis une archive .zip, .7z ou .rar. Les fichiers d'origine du jeu sont sauvegardés et remis en place quand tu retires le mod.
- Les mods avec installateur FOMOD sont pris en charge, étape par étape, avec images et options.
- Conflits entre mods, profils, ordre de priorité par glisser-déposer, tout activer ou désactiver, recherche de mises à jour.
- **Découvrir** : parcours Nexus Mods sans clé API. Le navigateur intégré installe le mod quand tu cliques sur « Slow download ».
- Les liens « Mod Manager Download » du site peuvent s'ouvrir dans l'application. C'est désactivé par défaut, et ton ancien gestionnaire (Vortex, MO2) est remis en place si tu coupes l'option.

### Émulateurs (nouvelle page)
- 24 émulateurs sont reconnus : RetroArch, PCSX2, RPCS3, Dolphin, Cemu, Ryujinx, PPSSPP, DuckStation, Xenia, shadPS4…
- Ajoute ton dossier de jeux rétro (ISO, CHD, NSP…) : les jeux apparaissent dans **Mes jeux** et se lancent dans le bon émulateur.
- Un guide en 3 étapes, et des onglets Manettes et Dossiers.

### Manettes
- Les DualShock 4 et DualSense sont reconnues en entier, même quand Steam Input les cache.
- Les icônes PlayStation s'affichent automatiquement quand une manette Sony est branchée. Tu peux toujours choisir dans Paramètres.
- 17 boutons sont reconnus au lieu de 4, ainsi que les manettes génériques.
- Le stick droit fait défiler les pages, avec une petite vibration qu'on peut couper.
- Fini les doubles clics. Sur l'accueil, LB et RB changent de jeu mis en avant.

### Paramètres
- Nouvelles sections Apparence, Compatibilité, Nexus Mods et Mises à jour des outils.

### Langues
- Français, anglais et espagnol complets. En arabe, russe, allemand et portugais, les textes pas encore traduits s'affichent en anglais au lieu de rester vides.
- Les liens Instant Gaming s'ouvrent dans la langue de l'application.

---

## Revenir à l'original

Relance l'installeur en ligne de commande avec `-Restore` :

```powershell
.\Project-Lightning-Reworked-Setup.exe -Restore
```

L'application officielle, sauvegardée au moment de l'installation, est remise en place.

## Mises à jour

Reworked se met à jour tout seul. Il vérifie toutes les 6 heures (et peu après le démarrage) si une nouvelle version est publiée ici. Si c'est le cas :
- il télécharge la nouvelle version et contrôle son empreinte SHA-256 ; sans empreinte valide, rien n'est installé ;
- il l'installe quand tu fermes l'application, ou tout de suite si tu cliques sur le bandeau de mise à jour.

Les mises à jour automatiques de Project Lightning officiel restent désactivées, sinon elles effaceraient Reworked. Quand une nouvelle version officielle sort, Reworked est mis à jour pour elle ici.

Tu peux aussi toujours télécharger le dernier installeur et le relancer à la main.

## Note

Ce dépôt ne contient que les fichiers modifiés. Project Lightning lui-même est téléchargé depuis son dépôt officiel au moment de l'installation.
