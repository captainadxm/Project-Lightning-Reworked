# Project Lightning Reworked
*English version: [README.md](README.md)*

Une version retravaillée de **Project Lightning 5.1.0** : interface Liquid Glass sur toutes les pages, téléchargements multi-source beaucoup plus rapides, installation automatique, pages Mods et Émulateurs, recommandations, statistiques de jeu fiables, mises à jour automatiques et de nombreuses corrections. Elle s'installe en un clic par-dessus l'application officielle.

*Application d'origine par ByDraXx · Retravaillée par Adam*

---

## Sommaire
- [Installation](#installation)
- [Revenir à l'original](#revenir-à-loriginal)
- [Mises à jour](#mises-à-jour)
- [Téléchargements : multi-source](#téléchargements--multi-source)
- [Vitesse de téléchargement : avant / Reworked](#vitesse-de-téléchargement--avant--reworked)
- [Téléchargements : espace, étapes et sécurité](#téléchargements--espace-étapes-et-sécurité)
- [Après le téléchargement : installation et lancement](#après-le-téléchargement--installation-et-lancement)
- [Interface et pages](#interface-et-pages)
- [Code source](#code-source)

---

## Installation

1. Télécharge **`Project-Lightning-Reworked-Setup.exe`** dans la section *Releases* (à droite).
2. Double-clique dessus. Si Windows affiche « Windows a protégé votre ordinateur », clique sur **Informations complémentaires**, puis sur **Exécuter quand même** (l'installeur n'est pas signé).
3. Une fenêtre s'ouvre et s'occupe de tout :
   - **tu n'as pas Project Lightning** : elle télécharge l'installeur officiel depuis le GitHub du projet et le lance. Clique sur *Suivant* jusqu'au bout ;
   - **tu as une version plus ancienne** : elle la met d'abord à jour vers la 5.1.0 officielle ;
   - **tu as la 5.1.0** : elle applique Reworked tout de suite ;
   - **Reworked est déjà installé** : elle te dit que tout est à jour.
4. Project Lightning Reworked redémarre.

Si l'application est ouverte, l'installeur propose de la fermer.

**Tes affaires ne risquent rien.** Installer, réinstaller ou mettre à jour Reworked ne touche jamais à ton dossier de jeux, ta bibliothèque ni tes réglages. La sauvegarde de l'application d'origine faite la première fois est conservée telle quelle : tu peux toujours revenir en arrière.

## Revenir à l'original

Relance l'installeur en ligne de commande avec `-Restore` :

```powershell
.\Project-Lightning-Reworked-Setup.exe -Restore
```

L'application officielle, sauvegardée à l'installation, est remise en place. Tes jeux, ta bibliothèque et tes réglages restent où ils sont.

## Mises à jour

Reworked se met à jour tout seul :
- il cherche une nouvelle version **au lancement de l'application, puis toutes les minutes** ;
- il télécharge la nouvelle version et vérifie son empreinte **SHA-256** ; sans empreinte valide, rien n'est installé ;
- il l'installe **quand tu fermes l'application**, ou tout de suite si tu cliques sur le bandeau de mise à jour.

Les mises à jour automatiques du Project Lightning officiel restent désactivées, sinon elles effaceraient Reworked. Quand une nouvelle version officielle sort, Reworked est mis à jour pour elle ici. Tu peux aussi toujours télécharger le dernier installeur et le relancer à la main.

---

## Téléchargements : multi-source

C'est le plus gros changement. Un même jeu est souvent publié sur plusieurs hébergeurs. L'application peut maintenant les utiliser **tous en même temps**, au lieu d'en choisir un seul. Pour l'activer, coche la case **« Multi-source »** au moment du téléchargement. La première fois que tu télécharges un jeu, une petite astuce te propose de l'activer.

**Comment ça marche**
- L'application vérifie d'abord que chaque hébergeur sert le même fichier : même taille et même empreinte SHA-256 sur trois échantillons (début, milieu, fin).
- Le fichier est découpé en morceaux de 4 à 8 Mo. Chaque morceau est téléchargé depuis un hébergeur différent, en parallèle : les vitesses s'additionnent.
- Jusqu'à 8 sources et 192 connexions. La vitesse de chaque miroir est mesurée avant de commencer, et le plus rapide reçoit le plus de travail.

**Quand un hébergeur flanche**
- Si un morceau ne reçoit plus rien pendant plus de 10 s, une autre connexion le reprend.
- Chaque morceau est réessayé jusqu'à 2 fois sur un autre miroir.
- Une source morte (lien expiré, blocage Cloudflare, redirection) est remplacée par les autres, sans message d'erreur.
- Si un hébergeur répond « trop de requêtes », l'application réduit le nombre de connexions vers lui et s'en souvient pour la prochaine fois.

**Ton fichier est vérifié**
- Chaque octet écrit est vérifié. À la fin, l'application contrôle que rien ne manque et que rien ne se chevauche.
- 8 échantillons au hasard sont comparés entre miroirs. S'ils diffèrent, l'échantillon est retéléchargé. S'ils diffèrent encore, le téléchargement s'arrête plutôt que de te donner un fichier cassé.
- Un fichier n'est jamais marqué « terminé » si sa taille n'est pas exactement celle annoncée.

**Pauses et coupures**
- **Pause instantanée** : le bouton Pause coupe toutes les connexions en moins de 2 secondes, et plus rien n'est écrit sur le disque.
- La progression est enregistrée toutes les 2 secondes. Après une pause, une coupure ou un redémarrage, seules les parties manquantes sont redemandées.

**Même avec une seule source, c'est plus rapide**
- Un lien unique est téléchargé avec 16 à 96 connexions en parallèle (6 pour les sites protégés par Cloudflare). Une partie trop lente est redécoupée à la volée.
- Les archives en plusieurs parties (part01, part02…) se téléchargent jusqu'à 8 à la fois, avec une seule barre de progression.

**Torrent d'abord, hébergeurs en secours**
- Quand un torrent existe, il est essayé en premier. Si personne ne le partage après 45 s, ou s'il est deux fois plus lent que les hébergeurs, l'application bascule seule vers les hébergeurs.
- Les liens magnet identiques sont regroupés pour trouver plus de pairs. Deux éditions différentes d'un jeu ne sont jamais mélangées.

**Hébergeurs pris en charge**
- GoFile, Buzzheavier, Rootz, MegaDB, AnkerGames et Catbox.
- Nouveaux : Pixeldrain, FuckingFast et n'importe quel lien direct.
- Les vérifications Cloudflare sont gérées, ainsi que les nouveaux domaines de Buzzheavier et le jeton GoFile quand il a expiré.

**Lien collé**
- Tu peux coller un lien d'hébergeur, un magnet ou l'adresse d'une page de téléchargement. L'application trouve les liens seule et garde l'entrée dans ton catalogue.

## Vitesse de téléchargement : avant / Reworked

Nous avons mesuré la vitesse avec un test en laboratoire équitable et reproductible : le même fichier de 64 Mo, servi par des serveurs de test locaux qui limitent chaque connexion à 8 Mo/s (comme le fait un hébergeur classique). Chaque méthode a été lancée deux fois ; le tableau donne la fourchette.

| Méthode | Temps pour 64 Mo | Vitesse | Par rapport à avant |
|---|---|---|---|
| **Avant** : une seule connexion | ~8 s | ~8 Mo/s | 1× |
| **Reworked** : un hébergeur, découpé en 4 connexions parallèles | 2,2 à 2,7 s | 24 à 30 Mo/s | **3 à 3,8× plus rapide** |
| **Reworked** : multi-source, 2 miroirs à la fois | 1,3 à 2 s | 33 à 49 Mo/s | **4,2 à 6,2× plus rapide** |
| **Reworked** : reprise après pause | 1 à 1,4 s | 47 à 64 Mo/s | seules les parties manquantes sont retéléchargées (37 % du fichier réutilisé) |

**Limites honnêtes** : ce sont des chiffres de laboratoire. La vitesse réelle dépend de ta connexion et de la rapidité des hébergeurs ce jour-là. Si ta connexion est déjà saturée par un seul hébergeur, Reworked ne peut pas aller au-delà. Plus un jeu a de miroirs, plus le gain est grand.

## Téléchargements : espace, étapes et sécurité

**Des étapes claires avec les tailles exactes**
- La fenêtre Téléchargements affiche l'étape réelle du jeu : **Téléchargement**, **Vérification**, **Décompression**, **Installation**, chacune avec les tailles exactes (par exemple « 12,4 Go sur 58,1 Go »).
- Elle affiche aussi le nombre de connexions, la vitesse totale, le temps écoulé et un temps restant qui ne saute plus dans tous les sens. Quand un torrent n'a pas de pairs, elle le dit au lieu d'afficher « 0 octet ».
- La fenêtre est en verre, comme le reste de l'application.

**Vérification de l'espace disque**
- Avant qu'un téléchargement commence, l'application additionne tout ce dont le jeu a besoin : le téléchargement **plus** la décompression. Elle affiche **« Espace nécessaire »** et te prévient si le disque est trop petit. Ce qui est déjà téléchargé est déduit.
- Si le jeu est gros et que ton disque principal est un disque dur, il est installé sur ton SSD quand il y a la place.

**Nettoyage automatique des archives oubliées**
- D'anciennes versions laissaient parfois des morceaux d'archive après la décompression : un jeu pouvait prendre deux fois sa vraie taille sur le disque.
- Après une mise à jour, ces restes sont trouvés et supprimés automatiquement, **seulement quand 7-Zip prouve que leur contenu est entièrement décompressé** à côté (mêmes fichiers, mêmes tailles). Dans le doute, rien n'est supprimé. Les exécutables du jeu, les fichiers .exe/.dll et les sauvegardes ne sont jamais touchés. Chaque suppression est notée dans `nettoyage.log`.

**Détection « Déjà téléchargé »**
- Si le dossier d'un jeu contient déjà un téléchargement complet (par exemple un repack décompressé mais jamais installé), l'application le voit et propose **Installer maintenant** (ou décompresser) au lieu de tout retélécharger.

**Les gros téléchargements ne lâchent pas**
- Si le lien d'un hébergeur expire pendant un gros téléchargement (par exemple AnkerGames), l'application demande un lien neuf et ne télécharge que les parties manquantes, jusqu'à 6 essais.
- Les fichiers partiels de plus de 64 Mo sont toujours conservés. Un échec à 99 % ne supprime plus le fichier.
- Si ça échoue encore, le téléchargement est **mis en pause au lieu d'échouer** : Reprendre repart là où il s'était arrêté.

**Arrêter ne casse rien**
- Arrêter un téléchargement ne supprime jamais un jeu déjà installé dans ce dossier.

## Après le téléchargement : installation et lancement

- **Installation automatique** : l'application lance le setup, clique sur « Suivant » et « Installer » à ta place (DirectX compris) et choisit ton dossier de jeux. Sur un PC avec 8 Go de RAM ou moins, elle coche l'option qui limite l'usage de la mémoire. Le jeu est ajouté à la bibliothèque même si tu as fermé la fenêtre pendant l'installation.
- La décompression est plus rapide (les ZIP sont décompressés en parallèle), la barre ne recule plus, et une décompression 7z bloquée est détectée.
- **Exécutable trouvé tout seul** : l'application choisit le bon programme pour lancer le jeu (pour GTA VI, l'Americas Launcher). **Parcourir** s'ouvre directement dans le dossier du jeu.
- **Raccourci sur le bureau** créé après l'installation (désactivable dans les Paramètres).
- **Americas Launcher réglé pour ton PC** : les réglages graphiques du lanceur sont adaptés à ton matériel automatiquement. Tu peux le désactiver dans la fenêtre de réglages du jeu (Bibliothèque). Si tu modifies un réglage toi-même, l'application n'y touche plus. Le réglage est réappliqué après les mises à jour de l'application ou du lanceur.
- **OnlineFix appliqué automatiquement** après l'installation, seulement quand il existe une correspondance exacte pour ce jeu (même identifiant Steam, ou exactement le même titre sans autre jeu possible). Désactivable dans les Paramètres.

---

## Interface et pages

### Interface Liquid Glass
- Un vrai effet de verre partout : les bords courbent la lumière, il y a un reflet et la surface s'éclaire sous la souris. Il se coupe tout seul sur les PC peu puissants ou si tu as réduit la transparence dans Windows.
- Une goutte de verre glisse d'un onglet à l'autre avec un petit rebond. Tu peux aussi la faire glisser à la main.
- Le même verre sur toutes les pages : barre d'onglets, cartes, boutons, pastilles, champs de recherche, panneaux, fenêtres (Accueil, Nexus, Bibliothèque, Téléchargements, Mods, Émulateurs, Instant Gaming, Outils, Paramètres).
- Thèmes sombre, clair ou « Système », et niveau de transparence réglable dans **Paramètres › Apparence**.
- Les images trop petites sont affichées plus nettes.

### Navigation
- Les pages se préparent en arrière-plan : plus d'écran blanc ni de flash quand tu changes d'onglet.
- Recliquer sur l'onglet actif te ramène en haut de la page.
- Un onglet **Outils** regroupe Lightning Tools, Bypass et OnlineFix.

### Accueil
- Les jeux mis en avant sont les **vrais meilleurs jeux du moment**, pas une liste figée.
- Chaque jeu affiche un badge **Disponible** ou **Installé**.
- Les points sous le jeu mis en avant sont cliquables et mènent directement à un jeu.
- Actualités du projet, jeux les plus attendus, nouveautés populaires, ta liste et tes jeux. Dates de sortie en clair (« Sort dans 3 jours »).
- Les bandes-annonces se lancent en plein écran. **Ma liste** permet de suivre un jeu même s'il n'est pas sur Steam. Hors ligne, l'accueil affiche ta bibliothèque.

### Nexus
- **Recommandé pour toi** : suggestions basées sur ton temps de jeu (Steam compris), tes notes, ta liste et les jeux que tu as écartés. Chaque suggestion dit pourquoi elle t'est proposée.
- Nouvelles rangées : **Reprendre là où tu t'es arrêté**, **Ta pile à finir** et **Parce que tu viens de regarder…**. Note un jeu de 1 à 5 étoiles ou clique sur « Pas pour moi ».
- La page est gardée **6 heures** : elle s'affiche tout de suite quand tu reviens.
- **Connexion réparée** : le captcha de Nexus Mods fonctionne de nouveau, et si ça échoue encore tu peux te connecter via ton navigateur.
- Les liens « Mod Manager Download » (nxm) du site peuvent s'ouvrir dans l'application. C'est désactivé par défaut, et ton ancien gestionnaire (Vortex, MO2) est remis si tu désactives l'option.

### Bibliothèque
- **Statistiques** : heures totales, heures cette semaine, jeu le plus joué, série de jours joués. **Continuer** relance ton dernier jeu en un clic.
- **Temps de jeu fiable** : le temps où le PC est en veille ou éteint n'est pas compté, et un lanceur resté ouvert alors que le jeu est fermé n'ajoute pas d'heures.
- **Importe tes jeux Steam, Epic et GOG** déjà installés. L'application lit seulement leurs fichiers : pas de compte, pas de mot de passe, rien n'est modifié.
- **Vérifie l'intégrité** d'un jeu : via Steam ou Epic, avec les fichiers .md5 et .sfv fournis, ou en comparant le dossier à un instantané pris juste après l'installation.
- Un **badge de compatibilité** (vert, jaune ou rouge) compare ton PC à la configuration demandée par le jeu.
- Un badge **« Nouveau »** apparaît sur les jeux ajoutés récemment. L'ordre de tri est mémorisé. La recherche comprend les abréviations (« gta 6 » trouve *Grand Theft Auto VI*). Masque et réaffiche des jeux, ajoute des options de lancement (par exemple `-dx12`).
- La fenêtre de réglages d'un jeu fonctionne de nouveau (les onglets Médias et Danger étaient vides).

### Mods (nouvelle page)
- Tes jeux sont détectés et reliés à leur page Nexus Mods.
- Installe un mod depuis une archive .zip, .7z ou .rar. Les fichiers d'origine du jeu sont sauvegardés et remis quand tu retires le mod.
- Les installeurs **FOMOD** sont pris en charge, étape par étape, avec images et options.
- **Conflits**, **profils**, ordre de priorité par glisser-déposer, tout activer ou désactiver, vérification des mises à jour.
- **Découvrir** : parcours Nexus Mods sans clé API.

### Émulateurs (nouvelle page)
- 24 émulateurs reconnus : RetroArch, PCSX2, RPCS3, Dolphin, Cemu, Ryujinx, PPSSPP, DuckStation, Xenia, shadPS4…
- Ajoute ton propre dossier de jeux rétro (ISO, CHD, NSP…) : les jeux apparaissent dans **Mes jeux** et se lancent dans le bon émulateur.
- **Aucune ROM ni aucun BIOS n'est fourni.** La page renvoie seulement vers les sites officiels des émulateurs.

### Manettes
- DualShock 4 et DualSense entièrement reconnues, même quand Steam Input les cache. Les icônes PlayStation s'affichent automatiquement.
- 17 boutons reconnus au lieu de 4, ainsi que les manettes génériques.
- Le stick droit fait défiler les pages. Le drift des sticks est détecté et compensé automatiquement.
- Plus de doubles clics. Sur l'accueil, LB et RB changent le jeu mis en avant.

### Paramètres
- Nouvelles sections : Apparence, Compatibilité, Nexus Mods, Bibliothèque (raccourci bureau, OnlineFix automatique) et Mises à jour des outils.

### Langues
- Français, anglais et espagnol sont complets. En arabe, russe, allemand et portugais, le texte pas encore traduit s'affiche en anglais au lieu de rester vide.
- Les liens Instant Gaming s'ouvrent dans la langue de l'application.

---

## Code source

Le dossier [`src/`](src/) contient **seulement les fichiers modifiés ou ajoutés** par rapport au Project Lightning 5.1.0 officiel, aux mêmes emplacements. Les fichiers officiels non modifiés ne sont pas redistribués. Le code modifié est repéré par des commentaires `// [rework]`.

Les scripts de construction sont dans [`setup/`](setup/) et [`tools/`](tools/). Voir [BUILD.md](BUILD.md) pour construire l'installeur toi-même.

À l'installation, Project Lightning lui-même est téléchargé depuis son dépôt officiel.

---

*Application d'origine par ByDraXx · Retravaillée par Adam*
