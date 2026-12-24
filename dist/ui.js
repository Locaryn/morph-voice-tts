// Panneau Studio de la synthèse vocale : un texte, un modèle installé, le clip.
(function () {
  "use strict";

  // ── Le gabarit du panneau ─────────────────────────────────────────────────
  // Rendu dans le document, avec les seules classes de l'application : le
  // thème clair ou sombre s'applique sans rien recopier. Le texte passe par
  // `textContent`, jamais par du HTML assemblé.

  /** Les propriétés de style se posent une à une, jamais par l'attribut
   *  `style` : la politique de sécurité de l'application peut le bloquer. */
  function poser(noeud, styles) {
    for (const [cle, valeur] of Object.entries(styles || {})) noeud.style[cle] = valeur;
    return noeud;
  }

  function el(balise, attributs, enfants, styles) {
    const noeud = document.createElement(balise);
    for (const [cle, valeur] of Object.entries(attributs || {})) {
      if (valeur === false || valeur == null) continue;
      noeud.setAttribute(cle, valeur === true ? "" : String(valeur));
    }
    noeud.append(...(enfants || []));
    return poser(noeud, styles);
  }

  function pont() {
    return window.locaryn || window.LocarynPluginAPI || null;
  }

  function texteErreur(e) {
    return String((e && e.message) || e)
      .replace(/^Error:\s*/, "")
      .replace(/^JSON-RPC error: code=-?\d+, message=/, "");
  }

  /** Appeler un outil du morph ; sa réponse arrive en texte JSON. */
  async function appeler(outil, entree) {
    const api = pont();
    if (!api || !api.invokeExtensionTool) {
      throw new Error("L'application ne répond pas à ce panneau. Rouvrez le Studio.");
    }
    const brut = await api.invokeExtensionTool(outil, entree || {});
    if (typeof brut !== "string") return brut;
    try {
      return JSON.parse(brut);
    } catch (_) {
      // Un outil peut aussi rendre un message en clair : c'est lui qu'on montre.
      throw new Error(brut || "Réponse vide.");
    }
  }

  function bloc(titre, enfants) {
    const tete = titre ? [el("h3", { class: "locaryn-gen-label" }, [titre], { margin: "0" })] : [];
    return el("section", { class: "locaryn-gen-block" }, [...tete, ...enfants]);
  }

  function indication(texte) {
    return el("p", { class: "locaryn-field-hint" }, texte ? [texte] : []);
  }

  function champ(libelle, controle, aide) {
    const enfants = [el("label", { class: "locaryn-field-label", for: controle.id }, [libelle]), controle];
    if (aide) enfants.push(indication(aide));
    return el("div", { class: "locaryn-field" }, enfants, { minWidth: "0" });
  }

  function liste(id, choix, valeur) {
    const s = el("select", { class: "locaryn-select", id: id }, choix.map(([v, nom]) => el("option", { value: v }, [nom])));
    s.value = valeur;
    return s;
  }

  function bouton(texte, genre, action) {
    const b = el("button", { type: "button", class: genre === "principal" ? "locaryn-btn-primary" : "locaryn-btn-ghost" }, [texte], {
      minHeight: "40px",
    });
    b.addEventListener("click", action);
    return b;
  }

  /** Deux colonnes dès que la place mesurée le permet, une seule sinon. */
  function colonnes(gauche, droite, seuil, largeurMax) {
    const grille = el("div", {}, [gauche, droite], {
      display: "grid",
      alignItems: "start",
      gap: "16px",
      width: "100%",
      maxWidth: largeurMax || "none",
      gridTemplateColumns: "minmax(0,1fr)",
    });
    new ResizeObserver(() => {
      const voulu = grille.getBoundingClientRect().width >= seuil ? "minmax(0,1fr) minmax(0,1fr)" : "minmax(0,1fr)";
      if (grille.style.gridTemplateColumns !== voulu) grille.style.gridTemplateColumns = voulu;
    }).observe(grille);
    return grille;
  }

  /** La zone de résultat : vide, en cours, en erreur ou remplie. */
  function zoneResultat(titre, vide) {
    const contenu = el("div", { "aria-live": "polite" }, [], { display: "flex", flexDirection: "column", gap: "12px", minWidth: "0" });
    const noeud = bloc(titre, [contenu]);
    let horloge = 0;
    const montrer = (enfants) => {
      clearInterval(horloge);
      contenu.replaceChildren(...enfants);
    };
    const zone = {
      noeud: noeud,
      vider: () => montrer([indication(vide)]),
      erreur: (e) => montrer([el("div", { class: "locaryn-gen-error", role: "alert" }, [texteErreur(e)], { overflowWrap: "anywhere" })]),
      remplir: montrer,
      /** L'attente dit depuis combien de temps : un moteur local peut être lent. */
      attendre: (texte) => {
        const depart = Date.now();
        const secondes = el("span", { "aria-hidden": "true" });
        montrer([el("p", { class: "locaryn-field-hint", role: "status" }, [texte, secondes])]);
        horloge = setInterval(() => {
          if (!secondes.isConnected) return clearInterval(horloge);
          secondes.textContent = " " + Math.floor((Date.now() - depart) / 1000) + " s";
        }, 1000);
      },
    };
    zone.vider();
    return zone;
  }

  /** Un bouton qui lance un travail : désactivé tant qu'il manque une saisie,
   *  et pendant le travail. L'échec s'affiche dans la zone de résultat. */
  function lancer(b, zone, attente, pret, travail) {
    let occupe = false;
    const libelle = b.textContent;
    const actualiser = () => {
      b.disabled = occupe || !pret();
      b.textContent = occupe ? attente : libelle;
    };
    b.addEventListener("click", async () => {
      if (occupe || !pret()) return;
      occupe = true;
      actualiser();
      zone.attendre(attente);
      try {
        zone.remplir(await travail());
      } catch (e) {
        console.warn("[panneau]", e);
        zone.erreur(e);
      } finally {
        occupe = false;
        actualiser();
      }
    });
    actualiser();
    return actualiser;
  }

  // ── Synthèse vocale ───────────────────────────────────────────────────────
  class LocarynVoiceTtsPanel extends HTMLElement {
    connectedCallback() {
      if (this.firstChild) return;
      this.style.display = "block";
      this.texte = el("textarea", { class: "locaryn-textarea", id: "tts-texte", rows: 7, placeholder: "Le texte à lire à voix haute" });
      this.modele = liste("tts-modele", [["", "Recherche des modèles…"]], "");
      this.modele.disabled = true;
      const debit = liste(
        "tts-debit",
        [0.7, 0.85, 1, 1.15, 1.3, 1.5].map((v) => [String(v), String(v).replace(".", ",") + " ×" + (v === 1 ? " (normal)" : "")]),
        "1",
      );
      const zone = zoneResultat("Écoute", "Le clip s'affichera ici, prêt à écouter.");
      const lire = bouton("Générer la voix", "principal", () => {});
      this.actualiser = lancer(lire, zone, "Génération en cours…", () => this.texte.value.trim() !== "" && this.modele.value !== "", async () => {
        const r = await appeler("synthesize_speech", { text: this.texte.value, voice: this.modele.value, speed: Number(debit.value) });
        if (!r || !r.audio_path) throw new Error("Le moteur n'a produit aucun fichier audio.");
        const api = pont();
        const adresse = api.files ? api.files.assetUrl(r.audio_path) : r.audio_path;
        const details = [r.model, r.voice, r.language, Number(r.duration_seconds || 0).toFixed(1) + " s"].filter(Boolean).join(" · ");
        return [
          el("audio", { controls: true, autoplay: true, src: adresse }, [], { width: "100%" }),
          indication(details),
          el("div", { class: "locaryn-field-hint" }, [r.audio_path], { overflowWrap: "anywhere" }),
        ];
      });
      this.texte.addEventListener("input", this.actualiser);
      this.modele.addEventListener("change", this.actualiser);
      this.manque = el("div", { "aria-live": "polite" }, [], { display: "flex", flexDirection: "column", gap: "8px" });
      const saisie = bloc("", [
        champ("Texte à lire", this.texte),
        colonnes(champ("Modèle de voix", this.modele), champ("Débit", debit), 420),
        this.manque,
        el("div", { class: "locaryn-field-actions" }, [lire]),
      ]);
      this.append(colonnes(saisie, zone.noeud, 760, "1280px"));
      void this.chargerModeles();
    }

    async chargerModeles() {
      let modeles = [];
      try {
        const r = await appeler("list_voices");
        modeles = Array.isArray(r && r.usable) ? r.usable : [];
      } catch (e) {
        console.warn("[voix] modèles :", e);
        this.modele.replaceChildren(el("option", { value: "" }, ["Modèles illisibles"]));
        this.manque.replaceChildren(el("div", { class: "locaryn-gen-error", role: "alert" }, [texteErreur(e)], { overflowWrap: "anywhere" }));
        return;
      }
      if (!modeles.length) {
        this.modele.replaceChildren(el("option", { value: "" }, ["Aucun modèle installé"]));
        const api = pont();
        this.manque.replaceChildren(
          indication("Il faut un modèle de voix, Kokoro par exemple. Le catalogue le propose dans le filtre « Synthèse vocale »."),
          el("div", { class: "locaryn-field-actions" }, [bouton("Ouvrir le catalogue", "discret", () => api.ui.dispatchAction("navigate", { view: "models" }))]),
        );
        return;
      }
      this.modele.replaceChildren(...modeles.map((m) => el("option", { value: m }, [m])));
      this.modele.disabled = false;
      this.actualiser();
    }
  }

  if (!customElements.get("locaryn-voice-tts-panel")) {
    customElements.define("locaryn-voice-tts-panel", LocarynVoiceTtsPanel);
  }
})();
