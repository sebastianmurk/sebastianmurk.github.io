(function () {
  "use strict";

  const root = document.querySelector("[data-travel-map]");
  if (!root) return;

  const mapElement = document.getElementById("travels-map");
  const filterContainer = document.getElementById("travels-year-filters");
  const affiliationFilterContainer = document.getElementById(
    "travels-affiliation-filters",
  );
  const eventList = document.getElementById("travels-event-list");
  const resultSummary = document.getElementById("travels-result-summary");
  const listCount = document.getElementById("travels-list-count");
  const resetButton = document.getElementById("travels-reset-map");
  const gestureToggle = document.getElementById("travels-map-gesture-toggle");
  const mapHelp = document.getElementById("travels-map-help");
  const errorMessage = document.getElementById("travels-error");
  const mapTilerKeyPlaceholder = "PASTE_YOUR_PROTECTED_MAPTILER_KEY_HERE";
  const allowedContributionTypes = new Set(["Talk", "Seminar talk", "Poster"]);

  const currentYear = new Date().getFullYear();
  const oldestRecentYear = currentYear - 2;
  const olderYearColour = "#b23f5d";
  const yearColours = new Map([
    [currentYear, "#184e77"],
    [currentYear - 1, "#2f6fa8"],
    [oldestRecentYear, "#76a9d4"],
  ]);

  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  const usesCoarsePointer = window.matchMedia("(pointer: coarse)").matches;

  const markersById = new Map();
  const listButtonsById = new Map();
  const basemapButtonsByName = new Map();
  let map;
  let mapTilerLayer;
  let mapTilerApiKey = "";
  let markerCluster;
  let academicHomeLayer;
  let researchVisitLayer;
  let affiliationsToggleButton;
  let visitsToggleButton;
  let allEvents = [];
  let academicHomes = [];
  let researchVisits = [];
  let visibleEvents = [];
  let activeEventId = null;
  let activeYear = null;
  let activeBasemap = "streets";
  let affiliationsVisible = true;
  let visitsVisible = true;

  initialise().catch(showError);

  async function initialise() {
    if (!window.L || typeof window.L.markerClusterGroup !== "function") {
      throw new Error("The map library did not load.");
    }
    if (
      !window.L.maptiler ||
      typeof window.L.maptiler.maptilerLayer !== "function" ||
      !window.L.maptiler.MapStyle ||
      !window.L.maptiler.Language
    ) {
      throw new Error("The MapTiler map layer did not load.");
    }

    mapTilerApiKey = readMapTilerApiKey();

    const source = root.dataset.source;
    if (!source) throw new Error("No travel data source was configured.");

    const response = await fetch(source, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Travel data request failed (${response.status}).`);
    }

    const dataset = await response.json();
    allEvents = validateDataset(dataset);
    academicHomes = validateAcademicHomes(dataset.academicHomes);
    researchVisits = validateResearchVisits(dataset.researchVisits);

    createMap();
    createMarkers();
    createAcademicHomeMarkers();
    createResearchVisitMarkers();
    createYearFilters();
    applyYearFilter(null);
    observeMapSize();
    map.on("popupopen", clampPopupInsideMap);

    if (usesCoarsePointer) {
      configureTouchDragging();
    }

    resetButton.addEventListener("click", function () {
      fitVisibleEvents(true, true);
      mapElement.focus({ preventScroll: true });
    });
  }

  function readMapTilerApiKey() {
    const apiKey = (root.dataset.maptilerKey || "").trim();
    if (!apiKey || apiKey === mapTilerKeyPlaceholder) {
      throw new Error(
        "Add the protected MapTiler API key to travels/index.qmd before previewing the map.",
      );
    }
    return apiKey;
  }

  function validateDataset(dataset) {
    if (!dataset || !Array.isArray(dataset.events) || dataset.events.length === 0) {
      throw new Error("The travel dataset contains no events.");
    }

    const ids = new Set();
    const events = dataset.events.map(function (event) {
      const location = event && event.location;
      const requiredText = [
        event && event.id,
        event && event.name,
        event && event.startDate,
        event && event.endDate,
        event && event.hostOrganization,
        event && event.venue,
        location && location.city,
        location && location.country,
      ];

      if (requiredText.some(function (value) { return !value; })) {
        throw new Error("An event is missing information required by the map.");
      }
      if (ids.has(event.id)) {
        throw new Error(`Duplicate event identifier: ${event.id}`);
      }
      if (
        !Number.isFinite(location.latitude) ||
        !Number.isFinite(location.longitude) ||
        location.latitude < -90 ||
        location.latitude > 90 ||
        location.longitude < -180 ||
        location.longitude > 180
      ) {
        throw new Error(`Invalid coordinates for ${event.name}.`);
      }
      if (!Array.isArray(event.talks) || event.talks.length === 0) {
        throw new Error(`${event.name} has no linked talks.`);
      }

      event.talks.forEach(function (talk) {
        if (
          !talk ||
          !talk.title ||
          !allowedContributionTypes.has(talk.contributionType)
        ) {
          throw new Error(`${event.name} has invalid contribution information.`);
        }
        [talk.recordingUrl,talk.slidesUrl,talk.posterUrl,talk.publicationUrl]
          .filter(Boolean)
          .forEach(function (url) {
            if (!isSafeResourceUrl(url)) {
              throw new Error(`${event.name} contains an invalid contribution link.`);
            }
          });
        const hasPublicationUrl = Boolean(talk.publicationUrl);
        const hasPublicationLabel = Boolean(talk.publicationLabel);
        if (hasPublicationUrl !== hasPublicationLabel) {
          throw new Error(`${event.name} has incomplete publication information.`);
        }
        if (
          hasPublicationLabel &&
          !["Publication", "Preprint"].includes(talk.publicationLabel)
        ) {
          throw new Error(`${event.name} has an invalid publication label.`);
        }
      });

      ids.add(event.id);
      return event;
    });

    return events.sort(function (left, right) {
      return right.startDate.localeCompare(left.startDate) ||
        left.name.localeCompare(right.name);
    });
  }

  function validateAcademicHomes(homes) {
    if (!Array.isArray(homes)) return [];

    const ids = new Set(allEvents.map(function (event) { return event.id; }));
    return homes.map(function (home) {
      const location = home && home.location;
      const requiredText = [
        home && home.id,
        home && home.name,
        location && location.address,
        location && location.city,
        location && location.country,
      ];

      if (requiredText.some(function (value) { return !value; })) {
        throw new Error("An affiliation is missing information required by the map.");
      }
      if (ids.has(home.id)) {
        throw new Error(`Duplicate map identifier: ${home.id}`);
      }
      if (
        !Number.isFinite(location.latitude) ||
        !Number.isFinite(location.longitude) ||
        location.latitude < -90 ||
        location.latitude > 90 ||
        location.longitude < -180 ||
        location.longitude > 180
      ) {
        throw new Error(`Invalid coordinates for ${home.name}.`);
      }
      if (!Array.isArray(home.affiliations) || home.affiliations.length === 0) {
        throw new Error(`${home.name} has no affiliation information.`);
      }
      home.affiliations.forEach(function (affiliation) {
        if (
          !affiliation ||
          !affiliation.label ||
          !affiliation.title ||
          !affiliation.period
        ) {
          throw new Error(`${home.name} has incomplete affiliation information.`);
        }
      });

      if (home.thesisLinks !== undefined && !Array.isArray(home.thesisLinks)) {
        throw new Error(`${home.name} has invalid thesis links.`);
      }
      (home.thesisLinks || []).forEach(function (thesis) {
        if (
          !thesis ||
          !["Thesis", "BSc Thesis", "MSc Thesis", "PhD Thesis", "Review Article"].includes(thesis.label) ||
          !isSafeResourceUrl(thesis.url)
        ) {
          throw new Error(`${home.name} has an invalid thesis link.`);
        }
      });

      ids.add(home.id);
      return home;
    });
  }

  function isSafeResourceUrl(url) {
    if (typeof url !== "string" || /[\s\\]/.test(url)) return false;
    if (/^\/(?!\/)/.test(url)) return true;
    try {
      const parsed = new URL(url);
      return ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.host);
    } catch (_) {
      return false;
    }
  }

  function validateResearchVisits(visits) {
    if (visits === undefined) return [];
    if (!Array.isArray(visits)) {
      throw new Error("The research visits collection is invalid.");
    }
    const ids = new Set(allEvents.concat(academicHomes).map(function (item) {
      return item.id;
    }));
    return visits.map(function (visit) {
      const location = visit && visit.location;
      const requiredText = [
        visit && visit.id,
        visit && visit.name,
        visit && visit.host,
        visit && visit.period,
        location && location.city,
        location && location.country,
      ];
      if (requiredText.some(function (value) {
        return typeof value !== "string" || !value.trim();
      })) {
        throw new Error("A research visit is missing information required by the map.");
      }
      if (ids.has(visit.id)) {
        throw new Error(`Duplicate map identifier: ${visit.id}`);
      }
      if (
        !Number.isFinite(location.latitude) ||
        !Number.isFinite(location.longitude) ||
        location.latitude < -90 ||
        location.latitude > 90 ||
        location.longitude < -180 ||
        location.longitude > 180
      ) {
        throw new Error(`Invalid coordinates for ${visit.name}.`);
      }
      ids.add(visit.id);
      return visit;
    });
  }

  function createMap() {
    map = window.L.map(mapElement, {
      center: [18, 12],
      zoom: 2,
      minZoom: 1,
      maxZoom: 18,
      dragging: !usesCoarsePointer,
      zoomSnap: 0.5,
      zoomControl: false,
      scrollWheelZoom: true,
      worldCopyJump: true,
      preferCanvas: true,
    });

    map.createPane("academicHomesPane");
    map.getPane("academicHomesPane").style.zIndex = "625";
    map.createPane("researchVisitsPane");
    map.getPane("researchVisitsPane").style.zIndex = "620";

    map.attributionControl.setPrefix(
      '<a href="https://leafletjs.com/" target="_blank" rel="noopener">Leaflet</a>',
    );

    window.L.control.zoom({ position: "topleft" }).addTo(map);
    window.L.control.scale({
      position: "bottomleft",
      imperial: false,
      maxWidth: 120,
    }).addTo(map);

    mapTilerLayer = window.L.maptiler.maptilerLayer({
      apiKey: mapTilerApiKey,
      style: window.L.maptiler.MapStyle.STREETS,
      language: window.L.maptiler.Language.ENGLISH,
      maptilerLogo: true,
    }).addTo(map);
    createBasemapControl();

    markerCluster = window.L.markerClusterGroup({
      animate: !prefersReducedMotion,
      showCoverageOnHover: true,
      spiderfyOnMaxZoom: true,
      spiderfyDistanceMultiplier: 1.5,
      zoomToBoundsOnClick: true,
      maxClusterRadius: 3,
      iconCreateFunction: createClusterIcon,
    });
    markerCluster.addTo(map);
    academicHomeLayer = window.L.layerGroup().addTo(map);
    researchVisitLayer = window.L.layerGroup().addTo(map);
  }

  function createBasemapControl() {
    const control = window.L.control({ position: "topright" });
    control.onAdd = function () {
      const container = window.L.DomUtil.create(
        "div",
        "leaflet-bar travels-basemap-control",
      );
      container.setAttribute("role", "group");
      container.setAttribute("aria-label", "Map background");

      [
        ["streets", "Street"],
        ["satellite", "Satellite"],
      ].forEach(function (entry) {
        const name = entry[0];
        const label = entry[1];
        const button = document.createElement("button");
        button.type = "button";
        button.className = "travels-basemap-button";
        button.textContent = label;
        button.setAttribute("aria-pressed", name === activeBasemap ? "true" : "false");
        button.addEventListener("click", function () {
          setBasemap(name);
        });
        container.appendChild(button);
        basemapButtonsByName.set(name, button);
      });

      window.L.DomEvent.disableClickPropagation(container);
      window.L.DomEvent.disableScrollPropagation(container);
      return container;
    };
    control.addTo(map);
  }

  function setBasemap(name) {
    if (!mapTilerLayer || name === activeBasemap) return;

    const styles = {
      streets: window.L.maptiler.MapStyle.STREETS,
      satellite: window.L.maptiler.MapStyle.HYBRID,
    };
    const style = styles[name];
    if (!style) return;

    const sdkMap = typeof mapTilerLayer.getMaptilerSDKMap === "function"
      ? mapTilerLayer.getMaptilerSDKMap()
      : null;
    if (sdkMap && typeof sdkMap.once === "function") {
      sdkMap.once("style.load", function () {
        mapTilerLayer.setLanguage(window.L.maptiler.Language.ENGLISH);
      });
    }

    activeBasemap = name;
    mapTilerLayer.setStyle(style);
    basemapButtonsByName.forEach(function (button, buttonName) {
      button.setAttribute("aria-pressed", buttonName === name ? "true" : "false");
    });
  }

  function createMarkers() {
    allEvents.forEach(function (event) {
      const marker = window.L.marker(
        [event.location.latitude, event.location.longitude],
        {
          alt: `${event.name}, ${event.location.city}, ${event.location.country}`,
          icon: createMarkerIcon(event),
          keyboard: true,
          riseOnHover: true,
          title: event.name,
        },
      );

      marker.bindPopup(buildPopup(event), {
        autoPan: false,
        maxWidth: 390,
        minWidth: 360,
      });

      marker.on("click", function () {
        setActiveEvent(event.id, { scrollList: true });
      });

      markersById.set(event.id, marker);
    });
  }

  function createAcademicHomeMarkers() {
    academicHomes.forEach(function (home) {
      const marker = window.L.marker(
        [home.location.latitude, home.location.longitude],
        {
          alt:
            `${home.name}, ${home.location.city}, ` +
            `${home.location.country}, affiliation`,
          icon: createAcademicHomeIcon(home),
          keyboard: true,
          pane: "academicHomesPane",
          riseOnHover: true,
          title: `${home.name} — affiliation`,
        },
      );

      marker.bindPopup(buildAcademicHomePopup(home), {
        autoPan: false,
        className: "travels-affiliation-popup",
        maxWidth: 392,
        minWidth: 0,
      });

      marker.on("click", function () {
        setActiveEvent(null);
      });

      academicHomeLayer.addLayer(marker);
    });
  }

  function createResearchVisitMarkers() {
    researchVisits.forEach(function (visit) {
      const marker = window.L.marker(
        [visit.location.latitude, visit.location.longitude],
        {
          alt: `${visit.name}, ${visit.location.city}, research visit with ${visit.host}`,
          icon: createResearchVisitIcon(visit),
          keyboard: true,
          pane: "researchVisitsPane",
          riseOnHover: true,
          title: `${visit.name} — research visit`,
        },
      );
      marker.bindPopup(buildResearchVisitPopup(visit), {
        autoPan: false,
        className: "travels-visit-popup",
        maxWidth: 392,
        minWidth: 0,
      });
      marker.on("click", function () {
        setActiveEvent(null);
      });
      researchVisitLayer.addLayer(marker);
    });
  }

  function clampPopupInsideMap(event) {
  const popup = event.popup;
  const popupElement = popup.getElement();

  if (!popupElement) return;

  const baseOffset = window.L.point(0, 7);
  const inset = 8;

  popup.options.offset = baseOffset;
  popupElement.classList.remove("is-map-clamped");
  popupElement.style.visibility = "hidden";
  popup.update();

  window.requestAnimationFrame(function () {
    if (!popupElement.isConnected) {
      popupElement.style.visibility = "";
      return;
    }

    const mapBounds = mapElement.getBoundingClientRect();
    const popupBounds = popupElement.getBoundingClientRect();

    let shiftX = 0;
    let shiftY = 0;

    if (popupBounds.left < mapBounds.left + inset) {
      shiftX = mapBounds.left + inset - popupBounds.left;
    } else if (popupBounds.right > mapBounds.right - inset) {
      shiftX = mapBounds.right - inset - popupBounds.right;
    }

    if (popupBounds.top < mapBounds.top + inset) {
      shiftY = mapBounds.top + inset - popupBounds.top;
    }

    const zoomControl = mapElement.querySelector(
      ".leaflet-control-zoom",
    );

    if (zoomControl) {
      const zoomBounds = zoomControl.getBoundingClientRect();

      const adjustedLeft = popupBounds.left + shiftX;
      const adjustedRight = popupBounds.right + shiftX;
      const adjustedTop = popupBounds.top + shiftY;
      const adjustedBottom = popupBounds.bottom + shiftY;

      const overlapsZoom =
        adjustedLeft < zoomBounds.right + inset &&
        adjustedRight > zoomBounds.left - inset &&
        adjustedTop < zoomBounds.bottom + inset &&
        adjustedBottom > zoomBounds.top - inset;

      if (overlapsZoom) {
        const safeLeft = zoomBounds.right + inset;
        const roomToRight =
          mapBounds.right - inset - safeLeft;

        if (popupBounds.width <= roomToRight) {
          shiftX += safeLeft - adjustedLeft;
        } else {
          shiftY += Math.max(
            0,
            zoomBounds.bottom + inset - adjustedTop,
          );
        }
      }
    }

    if (shiftX !== 0 || shiftY !== 0) {
      popup.options.offset = window.L.point(
        baseOffset.x + shiftX,
        baseOffset.y + shiftY,
      );

      popupElement.classList.add("is-map-clamped");
      popup.update();
    }

    popupElement.style.visibility = "";
  });
}

  function createMarkerIcon(event) {
    const colour = colourForYear(event.year);
    const accessibleName =
      `${event.name}, ${event.location.city}, ${event.location.country}, ${event.year}`;
    return window.L.divIcon({
      className: "travels-leaflet-marker",
      html:
        `<span class="travels-marker-dot" style="--marker-colour: ${colour}">` +
        `<span class="visually-hidden">${escapeHtml(accessibleName)}</span></span>`,
      iconAnchor: [13, 23],
      iconSize: [26, 26],
      popupAnchor: [0, -22],
    });
  }

  function createAcademicHomeIcon(home) {
    const accessibleName =
      `${home.name}, ${home.location.city}, ` +
      `${home.location.country}, affiliation`;

    return window.L.divIcon({
      className:
        "travels-leaflet-marker travels-leaflet-marker--academic-home",
      html:
        `<span class="travels-academic-home-symbol">` +
        academicHomeIconMarkup() +
        `<span class="visually-hidden">${escapeHtml(accessibleName)}</span>` +
        `</span>`,
      iconAnchor: [14, 21],
      iconSize: [28, 25],
      popupAnchor: [0, -22],
    });
  }

  function academicHomeIconMarkup() {
    return (
      `<svg class="travels-academic-home-cap" ` +
      `viewBox="0 0 32 28" aria-hidden="true" focusable="false">` +
      `<path class="travels-academic-home-cap-shape" ` +
      `d="M2.5 9.2 16 2.5 29.5 9.2 16 15.9Z"></path>` +
      `<path class="travels-academic-home-cap-shape" ` +
      `d="M7.5 13.4v6c4.7 3.5 12.3 3.5 17 0v-6L16 17.7Z"></path>` +
      `<path class="travels-academic-home-cap-tassel-outline" ` +
      `d="M29.5 9.2v9.1"></path>` +
      `<path class="travels-academic-home-cap-tassel" ` +
      `d="M29.5 9.2v9.1"></path>` +
      `<circle class="travels-academic-home-cap-end" ` +
      `cx="29.5" cy="20.2" r="1.55"></circle>` +
      `</svg>`
    );
  }

  function makeAcademicHomeSymbol(className) {
    const symbol = document.createElement("span");
    symbol.className = className;
    symbol.setAttribute("aria-hidden", "true");
    symbol.innerHTML = academicHomeIconMarkup();
    return symbol;
  }

  function createResearchVisitIcon(visit) {
    const accessibleName = `${visit.name}, research visit with ${visit.host}`;
    return window.L.divIcon({
      className: "travels-leaflet-marker travels-leaflet-marker--visit",
      html:
        `<span class="travels-visit-symbol">` +
        researchVisitIconMarkup() +
        `<span class="visually-hidden">${escapeHtml(accessibleName)}</span></span>`,
      // Offset the symbol to the right so a nearby event pin remains clickable.
      // The marker itself retains the visit's exact geographic coordinates.
      iconAnchor: [-4, 23],
      iconSize: [24, 24],
      popupAnchor: [16, -22],
    });
  }

  function researchVisitIconMarkup() {
    return (
      `<svg class="travels-visit-briefcase" viewBox="0 0 32 28" ` +
      `aria-hidden="true" focusable="false">` +
      `<path class="travels-visit-handle" d="M11 8V4h10v4"></path>` +
      `<rect class="travels-visit-case" x="3" y="8" width="26" height="17" rx="3"></rect>` +
      `<path class="travels-visit-seam" d="M3 15c8 5 18 5 26 0"></path>` +
      `<rect class="travels-visit-clasp" x="14" y="15" width="4" height="6" rx="1"></rect>` +
      `</svg>`
    );
  }

  function makeResearchVisitSymbol(className) {
    const symbol = document.createElement("span");
    symbol.className = className;
    symbol.setAttribute("aria-hidden", "true");
    symbol.innerHTML = researchVisitIconMarkup();
    return symbol;
  }

  function createClusterIcon(cluster) {
    const childMarkers = cluster.getAllChildMarkers();
    const childColours = new Set(
      childMarkers.map(function (marker) {
        const event = eventForMarker(marker);
        return event ? colourForYear(event.year) : null;
      }),
    );
    childColours.delete(null);

    const colour = childColours.size === 1
      ? Array.from(childColours)[0]
      : "#344d68";
    const count = cluster.getChildCount();

    return window.L.divIcon({
      className: "travels-cluster-icon",
      html:
        `<span class="travels-cluster" style="--cluster-colour: ${colour}">` +
        `<span aria-hidden="true">${count}</span>` +
        `<span class="visually-hidden">${count} events</span></span>`,
      iconAnchor: [19, 19],
      iconSize: [38, 38],
    });
  }

  function eventForMarker(marker) {
    for (const event of allEvents) {
      if (markersById.get(event.id) === marker) return event;
    }
    return null;
  }

  function createYearFilters() {
    const years = Array.from(new Set(
      [currentYear, currentYear - 1, oldestRecentYear].concat(
        allEvents.map(function (event) { return Number(event.year); }),
      ),
    )).sort(function (left, right) { return right - left; });
    filterContainer.replaceChildren();
    affiliationFilterContainer.replaceChildren();

    if (academicHomes.length > 0) {
      affiliationsToggleButton = makeAffiliationsToggleButton(academicHomes.length);
      affiliationFilterContainer.appendChild(affiliationsToggleButton);
      updateAffiliationsToggleButton();
    }
    if (researchVisits.length > 0) {
      visitsToggleButton = makeVisitsToggleButton(researchVisits.length);
      affiliationFilterContainer.appendChild(visitsToggleButton);
      updateVisitsToggleButton();
    }

    filterContainer.appendChild(
      makeFilterButton(null, "All events", allEvents.length),
    );

    // Retain future years if an upcoming event has already been added.
    years.filter(function (year) { return year >= oldestRecentYear; })
      .forEach(function (year) {
        const count = allEvents.filter(function (event) {
          return Number(event.year) === year;
        }).length;
        filterContainer.appendChild(makeFilterButton(year, String(year), count));
      });

    const olderEvents = allEvents.filter(function (event) {
      return Number(event.year) < oldestRecentYear;
    });
    if (olderEvents.length) {
      filterContainer.appendChild(
        makeFilterButton("older", olderYearsLabel(), olderEvents.length),
      );
    }
  }

  function olderYearsLabel() {
    const earliestYear = Math.min.apply(null, allEvents.map(function (event) {
      return Number(event.year);
    }));
    const lastOlderYear = oldestRecentYear - 1;
    return earliestYear === lastOlderYear
      ? String(earliestYear)
      : `${lastOlderYear}–${earliestYear}`;
  }

  function makeFilterButton(year, label, count) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "travels-year-filter";
    button.dataset.year = year === null ? "all" : String(year);
    button.setAttribute("aria-pressed", year === null ? "true" : "false");

    if (year !== null) {
      const dot = document.createElement("span");
      dot.className = "travels-year-dot";
      dot.style.setProperty("--year-colour", colourForYear(year));
      dot.setAttribute("aria-hidden", "true");
      button.appendChild(dot);
    }

    const labelElement = document.createElement("span");
    labelElement.textContent = label;
    button.appendChild(labelElement);

    const countElement = document.createElement("span");
    countElement.className = "travels-filter-count";
    countElement.textContent = String(count);
    countElement.setAttribute("aria-hidden", "true");
    button.appendChild(countElement);

    button.setAttribute(
      "aria-label",
      year === null
        ? `Show all ${count} events`
        : `Show ${count} events from ${label}`,
    );
    button.addEventListener("click", function () {
      applyYearFilter(year);
    });
    return button;
  }

  function makeAffiliationsToggleButton(count) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "travels-year-filter travels-affiliations-toggle";

    const symbol = makeAcademicHomeSymbol("travels-academic-home-key");

    const label = document.createElement("span");
    label.textContent = "Affiliations";

    const countElement = document.createElement("span");
    countElement.className = "travels-filter-count";
    countElement.textContent = String(count);
    countElement.setAttribute("aria-hidden", "true");

    button.append(symbol, label, countElement);
    button.addEventListener("click", function () {
      setAffiliationsVisible(!affiliationsVisible);
    });
    return button;
  }

  function makeVisitsToggleButton(count) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "travels-year-filter travels-visits-toggle";

    const symbol = makeResearchVisitSymbol("travels-visit-key");
    const label = document.createElement("span");
    label.textContent = "Visits";
    const countElement = document.createElement("span");
    countElement.className = "travels-filter-count";
    countElement.textContent = String(count);
    countElement.setAttribute("aria-hidden", "true");
    button.append(symbol, label, countElement);
    button.addEventListener("click", function () {
      setVisitsVisible(!visitsVisible);
    });
    return button;
  }

  function setVisitsVisible(visible) {
    visitsVisible = Boolean(visible);
    map.closePopup();
    if (visitsVisible) {
      if (!map.hasLayer(researchVisitLayer)) researchVisitLayer.addTo(map);
    } else if (map.hasLayer(researchVisitLayer)) {
      map.removeLayer(researchVisitLayer);
    }
    updateVisitsToggleButton();
    updateSummary();
    fitVisibleEvents(false);
  }

  function updateVisitsToggleButton() {
    if (!visitsToggleButton) return;
    visitsToggleButton.setAttribute("aria-pressed", visitsVisible ? "true" : "false");
    visitsToggleButton.setAttribute(
      "aria-label",
      `${visitsVisible ? "Hide" : "Show"} ${researchVisits.length} research ` +
        `${researchVisits.length === 1 ? "visit" : "visits"}`,
    );
  }

  function setAffiliationsVisible(visible) {
    affiliationsVisible = Boolean(visible);
    map.closePopup();

    if (affiliationsVisible) {
      if (!map.hasLayer(academicHomeLayer)) {
        academicHomeLayer.addTo(map);
      }
    } else if (map.hasLayer(academicHomeLayer)) {
      map.removeLayer(academicHomeLayer);
    }

    updateAffiliationsToggleButton();
    updateSummary();
    fitVisibleEvents(false);
  }

  function updateAffiliationsToggleButton() {
    if (!affiliationsToggleButton) return;

    const affiliationWord = academicHomes.length === 1
      ? "affiliation"
      : "affiliations";
    affiliationsToggleButton.setAttribute(
      "aria-pressed",
      affiliationsVisible ? "true" : "false",
    );
    affiliationsToggleButton.setAttribute(
      "aria-label",
      `${affiliationsVisible ? "Hide" : "Show"} ` +
        `${academicHomes.length} ${affiliationWord}`,
    );
  }

  function applyYearFilter(year) {
    activeYear = year;
    activeEventId = null;
    map.closePopup();

    visibleEvents = year === null
      ? allEvents.slice()
      : allEvents.filter(function (event) {
        return year === "older"
          ? Number(event.year) < oldestRecentYear
          : Number(event.year) === year;
      });

    markerCluster.clearLayers();
    markerCluster.addLayers(
      visibleEvents.map(function (event) { return markersById.get(event.id); }),
    );

    filterContainer
      .querySelectorAll(".travels-year-filter[data-year]")
      .forEach(function (button) {
        const buttonYear = button.dataset.year === "all"
          ? null
          : button.dataset.year === "older" ? "older" : Number(button.dataset.year);
        const selected = buttonYear === activeYear;
        button.setAttribute("aria-pressed", selected ? "true" : "false");
      });

    renderEventList();
    updateSummary();
    fitVisibleEvents(false);
  }

  function renderEventList() {
    eventList.replaceChildren();
    listButtonsById.clear();

    visibleEvents.forEach(function (event) {
      const item = document.createElement("li");
      item.className = "travels-event-item";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "travels-event-button";
      button.style.setProperty("--event-colour", colourForYear(event.year));
      button.setAttribute(
        "aria-label",
        `Show ${event.name} in ${event.location.city} on the map`,
      );

      const meta = document.createElement("span");
      meta.className = "travels-event-meta";

      const year = document.createElement("span");
      year.className = "travels-event-year";
      year.innerHTML =
        `<span class="travels-year-dot" style="--year-colour: ${colourForYear(event.year)}" ` +
        `aria-hidden="true"></span>${event.year}`;
      meta.appendChild(year);

      const date = document.createElement("span");
      date.className = "travels-event-date";
      date.textContent = formatDateRange(event.startDate, event.endDate);
      meta.appendChild(date);

      const name = document.createElement("span");
      name.className = "travels-event-name";
      name.textContent = event.name;

      const location = document.createElement("span");
      location.className = "travels-event-location";
      location.textContent = `${event.location.city}, ${event.location.country}`;

      button.append(meta, name, location);

      button.addEventListener("click", function () {
        showEventOnMap(event.id);
      });

      item.appendChild(button);
      eventList.appendChild(item);
      listButtonsById.set(event.id, button);
    });
  }

  function showEventOnMap(eventId) {
    const marker = markersById.get(eventId);
    if (!marker) return;

    setActiveEvent(eventId, { scrollList: false });
    markerCluster.zoomToShowLayer(marker, function () {
      if (activeEventId !== eventId) return;
      marker.openPopup();
      window.requestAnimationFrame(function () {
        if (activeEventId !== eventId) return;
        const popupContent = marker.getPopup().getContent();
        if (popupContent instanceof HTMLElement) {
          popupContent.focus({ preventScroll: true });
        }
      });
    });
  }

  function setActiveEvent(eventId, options) {
    activeEventId = eventId;
    listButtonsById.forEach(function (button, id) {
      const selected = id === activeEventId;
      button.classList.toggle("is-active", selected);
      if (selected) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    });

    const activeButton = listButtonsById.get(eventId);
    if (activeButton && options && options.scrollList) {
      activeButton.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "nearest",
      });
    }
  }

  function updateSummary() {
    const eventWord = visibleEvents.length === 1 ? "event" : "events";
    const visibleAffiliations = affiliationsVisible ? academicHomes : [];
    const affiliationWord = visibleAffiliations.length === 1
      ? "affiliation"
      : "affiliations";

    const visibleVisits = visitsVisible ? researchVisits : [];
    const visitWord = visibleVisits.length === 1 ? "research visit" : "research visits";
    const countries = new Set(
      visibleEvents.concat(visibleAffiliations, visibleVisits).map(function (item) {
        return item.location.country;
      }),
    ).size;

    const countryWord = countries === 1 ? "country" : "countries";
    const yearText = activeYear === null
      ? ""
      : ` from ${activeYear === "older" ? olderYearsLabel() : activeYear}`;
    let summary = `Showing ${visibleEvents.length} ${eventWord}${yearText}`;

    if (visibleAffiliations.length > 0) {
      summary +=
        ` and ${visibleAffiliations.length} ${affiliationWord}`;
    }

    if (visibleVisits.length > 0) {
      summary += ` and ${visibleVisits.length} ${visitWord}`;
    }

    resultSummary.textContent =
      `${summary} in ${countries} ${countryWord}.`;

    listCount.textContent = `${visibleEvents.length} ${eventWord}`;
  }

  function fitVisibleEvents(animate, includeAllLayers) {
    if (!map) return;

    window.requestAnimationFrame(function () {
      map.invalidateSize({ pan: false });
      const points = visibleEvents.map(function (event) {
        return [event.location.latitude, event.location.longitude];
      });

      if (includeAllLayers || activeYear === null || points.length === 0) {
        const additionalPlaces = (affiliationsVisible ? academicHomes : [])
          .concat(visitsVisible ? researchVisits : []);
        additionalPlaces.forEach(function (place) {
          points.push([place.location.latitude, place.location.longitude]);
        });
      }

      if (points.length === 0) return;

      if (points.length === 1) {
        map.setView(points[0], 7, {
          animate: animate && !prefersReducedMotion,
        });
        return;
      }

      map.fitBounds(window.L.latLngBounds(points), {
        animate: animate && !prefersReducedMotion,
        maxZoom: 7,
        padding: [34, 34],
      });
    });
  }

  function buildAcademicHomePopup(home) {
    const popup = document.createElement("article");
    popup.className = "travels-popup travels-academic-home-popup";
    popup.tabIndex = -1;
    popup.setAttribute("role", "region");
    popup.setAttribute("aria-label", `${home.name} affiliation details`);

    const meta = document.createElement("p");
    meta.className = "travels-popup-meta";

    const symbol = makeAcademicHomeSymbol("travels-academic-home-key");
    meta.append(symbol, document.createTextNode("Affiliation"));

    const title = document.createElement("h3");
    title.textContent = home.name;

    const details = document.createElement("dl");
    details.className = "travels-popup-details";

    const affiliationGroups = new Map();
    home.affiliations.forEach(function (affiliation) {
      if (!affiliationGroups.has(affiliation.label)) {
        affiliationGroups.set(affiliation.label, []);
      }
      affiliationGroups.get(affiliation.label).push(affiliation);
    });

    affiliationGroups.forEach(function (affiliations, label) {
      const displayLabel = label === "Degree" && affiliations.length > 1
        ? "Degrees"
        : label;
      appendAffiliationDetail(details, displayLabel, affiliations);
    });

    appendDetail(
      details,
      "Location",
      formatAddress(home.location) || formatLocation(home.location),
    );

    popup.append(meta, title, details);
    if (home.thesisLinks && home.thesisLinks.length) {
      const actions = document.createElement("p");
      actions.className = "travels-popup-actions";
      home.thesisLinks.forEach(function (thesis) {
        actions.appendChild(makeExternalLink(thesis.url, thesis.label));
      });
      popup.appendChild(actions);
    }
    return popup;
  }

  function buildResearchVisitPopup(visit) {
    const popup = document.createElement("article");
    popup.className = "travels-popup travels-research-visit-popup";
    popup.tabIndex = -1;
    popup.setAttribute("role", "region");
    popup.setAttribute("aria-label", `${visit.name} research visit details`);

    const meta = document.createElement("p");
    meta.className = "travels-popup-meta";
    meta.append(
      makeResearchVisitSymbol("travels-visit-key"),
      document.createTextNode("Research visit"),
    );
    const title = document.createElement("h3");
    title.textContent = visit.name;
    const dates = document.createElement("p");
    dates.className = "travels-popup-dates";
    dates.textContent = visit.period;
    const details = document.createElement("dl");
    details.className = "travels-popup-details";
    appendDetail(details, "Host", visit.host);
    appendDetail(
      details,
      "Location",
      formatAddress(visit.location) || formatLocation(visit.location),
    );
    popup.append(meta, title, dates, details);
    return popup;
  }

  function buildPopup(event) {
    const popup = document.createElement("article");
    popup.className = "travels-popup";
    popup.tabIndex = -1;
    popup.setAttribute("role", "region");
    popup.setAttribute("aria-label", `${event.name} event details`);

    const meta = document.createElement("p");
    meta.className = "travels-popup-meta";
    const dot = document.createElement("span");
    dot.className = "travels-year-dot";
    dot.style.setProperty("--year-colour", colourForYear(event.year));
    dot.setAttribute("aria-hidden", "true");
    meta.append(dot, document.createTextNode(`${event.year} · ${event.type}`));

    const title = document.createElement("h3");
    title.textContent = event.name;

    const dates = document.createElement("p");
    dates.className = "travels-popup-dates";
    dates.textContent = formatDateRange(event.startDate, event.endDate);

    const details = document.createElement("dl");
    details.className = "travels-popup-details";
    appendDetail(details, "Venue", event.venue);
    const address = formatAddress(event.location);
    appendDetail(
      details,
      "Location",
      address.endsWith(`, ${event.location.country}`)
        ? address
        : [address, formatLocation(event.location)].filter(Boolean).join(" · "),
    );
    appendDetail(details, "Host", event.hostOrganization);

    const talks = document.createElement("section");
    talks.className = "travels-popup-talks";
    const talksHeading = document.createElement("h4");
    talksHeading.textContent = contributionHeading(event.talks);
    const talkList = document.createElement(event.talks.length === 1 ? "div" : "ol");
    talkList.className = "travels-popup-talk-list";

    event.talks.forEach(function (talk) {
      const talkItem = document.createElement(
        event.talks.length === 1 ? "div" : "li",
      );
      talkItem.className = "travels-popup-talk";

      const talkTitle = document.createElement("p");
      talkTitle.className = "travels-popup-talk-title";
      talkTitle.textContent = talk.title;
      talkItem.appendChild(talkTitle);

      if (talk.recordingUrl || talk.slidesUrl || talk.posterUrl || talk.publicationUrl) {
        const actions = document.createElement("p");
        actions.className = "travels-popup-actions";
        if (talk.recordingUrl) {
          actions.appendChild(makeExternalLink(talk.recordingUrl, "Video"));
        }
        if (talk.slidesUrl) {
          actions.appendChild(makeExternalLink(talk.slidesUrl, "Slides"));
        }
        if (talk.posterUrl) {
          actions.appendChild(makeExternalLink(talk.posterUrl, "Poster"));
        }
        if (talk.publicationUrl) {
          actions.appendChild(
            makeExternalLink(talk.publicationUrl, talk.publicationLabel),
          );
        }
        talkItem.appendChild(actions);
      }

      talkList.appendChild(talkItem);
    });

    talks.append(talksHeading, talkList);
    popup.append(meta, title, dates, details, talks);

    if (event.url) {
      const eventAction = document.createElement("p");
      eventAction.className = "travels-popup-event-action";
      eventAction.appendChild(makeExternalLink(event.url, "Event website ↗"));
      popup.appendChild(eventAction);
    }

    return popup;
  }

  function contributionHeading(talks) {
    const types = Array.from(
      new Set(talks.map(function (talk) { return talk.contributionType; })),
    );
    if (types.length !== 1) return "Contributions";
    if (talks.length === 1) return types[0];
    if (types[0] === "Seminar talk") return "Seminar talks";
    return `${types[0]}s`;
  }

  function appendDetail(list, label, value) {
    if (!value) return;
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    list.append(term, description);
  }

  function appendAffiliationDetail(list, label, affiliations) {
    if (!affiliations.length) return;

    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");

    affiliations.forEach(function (affiliation) {
      const line = document.createElement("span");
      line.className = "travels-affiliation-line";
      line.textContent = [
        affiliation.title,
        affiliation.period,
        affiliation.note,
      ].filter(Boolean).join(" · ");
      description.appendChild(line);
    });

    list.append(term, description);
  }

  function makeExternalLink(url, label) {
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = label;
    return link;
  }

  function formatAddress(location) {
    const address = location.address || "";
    if (
      location.country !== "Czech Republic" &&
      location.country !== "Czechia"
    ) {
      return address;
    }
    return address.replace(
      /\b(\d{3})[ \u00a0](\d{2})\b/g,
      "$1\u00a0$2",
    );
  }

  function samePlaceName(left, right) {
    return left.trim().localeCompare(right.trim(), "en", {
      sensitivity: "base",
    }) === 0;
  }

  function formatLocation(location) {
    const parts = [location.city];
    if (location.region && !samePlaceName(location.region, location.city)) {
      parts.push(location.region);
    }
    parts.push(location.country);
    return parts.join(", ");
  }

  function formatDateRange(startDate, endDate) {
    const start = parseIsoDate(startDate);
    const end = parseIsoDate(endDate);

    if (startDate === endDate) return formatDateObject(start);

    if (
      start.getUTCFullYear() === end.getUTCFullYear() &&
      start.getUTCMonth() === end.getUTCMonth()
    ) {
      return (
        `${start.getUTCDate()}–${end.getUTCDate()} ` +
        `${monthName(end)} ${end.getUTCFullYear()}`
      );
    }

    if (start.getUTCFullYear() === end.getUTCFullYear()) {
      return (
        `${start.getUTCDate()} ${monthName(start)} – ` +
        `${end.getUTCDate()} ${monthName(end)} ${end.getUTCFullYear()}`
      );
    }

    return `${formatDateObject(start)} – ${formatDateObject(end)}`;
  }

  function parseIsoDate(value) {
    const parts = value.split("-").map(Number);
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  }

  function formatDateObject(date) {
    return `${date.getUTCDate()} ${monthName(date)} ${date.getUTCFullYear()}`;
  }

  function monthName(date) {
    return new Intl.DateTimeFormat("en-GB", {
      month: "long",
      timeZone: "UTC",
    }).format(date);
  }

  function colourForYear(year) {
    if (year === "older" || Number(year) < oldestRecentYear) return olderYearColour;
    if (yearColours.has(Number(year))) return yearColours.get(Number(year));
    return "#184e77"; // Future events use the most recent year's blue.
  }

  function escapeHtml(value) {
    return value.replace(/[&<>"']/g, function (character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      }[character];
    });
  }

  function configureTouchDragging() {
    gestureToggle.hidden = false;
    mapHelp.textContent =
      "Select an event from the list, use the zoom controls, or enable map dragging.";

    gestureToggle.addEventListener("click", function () {
      const shouldEnable = !map.dragging.enabled();
      if (shouldEnable) {
        map.dragging.enable();
      } else {
        map.dragging.disable();
      }

      gestureToggle.setAttribute("aria-pressed", shouldEnable ? "true" : "false");
      gestureToggle.textContent = shouldEnable
        ? "Disable map dragging"
        : "Enable map dragging";
      mapHelp.textContent = shouldEnable
        ? "Drag to move the map. Disable dragging to scroll past it more easily."
        : "Select an event from the list, use the zoom controls, or enable map dragging.";
    });
  }

  function observeMapSize() {
    if ("ResizeObserver" in window) {
      const observer = new ResizeObserver(function () {
        map.invalidateSize({ pan: false });
      });
      observer.observe(mapElement);
      return;
    }

    window.addEventListener("resize", function () {
      map.invalidateSize({ pan: false });
    });
  }

  function showError(error) {
    console.error(error);
    root.classList.add("has-error");
    errorMessage.hidden = false;
    errorMessage.textContent =
      "The academic travel map could not be loaded. Please try refreshing the page.";
    resultSummary.textContent = "Map unavailable.";
  }
})();
