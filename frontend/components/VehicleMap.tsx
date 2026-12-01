"use client";

import { useEffect, useRef, useState } from "react";

import type { Map as MapType, Marker } from "maplibre-gl";

import "maplibre-gl/dist/maplibre-gl.css";

import { api, time, type SafetyEvent } from "../lib/api";

export function VehicleMap({
  vehicle,
  location,
  gps,
  events,
}: {
  vehicle: string;
  location: any;
  gps: any;
  events: SafetyEvent[];
}) {
  const element = useRef<HTMLDivElement>(null);
  const map = useRef<MapType | null>(null);
  const marker = useRef<Marker | null>(null);
  const hazards = useRef<Marker[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [three, setThree] = useState(false);
  const [follow, setFollow] = useState(false);
  const [geoError, setGeoError] = useState("");
  const [watching, setWatching] = useState(false);
  const watch = useRef<number | null>(null);
  const [theme, setTheme] = useState("liberty");

  const actual = gps || location;
  const [destination, setDestination] = useState({
    latitude: "",
    longitude: "",
  });
  const [route, setRoute] = useState<any>(null);
  const [routing, setRouting] = useState(false);
  const routeRef = useRef<any>(null);
  routeRef.current = route;

  const eventRevision = events
    .filter((e) => e.type.startsWith("road_"))
    .map((e) => e.id + e.status)
    .join(",");

  function drawRoute(m: MapType, geometry: any) {
    if (!geometry) return;
    const data = { type: "Feature" as const, properties: {}, geometry };
    const source = m.getSource("guardian-route") as any;
    if (source) source.setData(data);
    else {
      m.addSource("guardian-route", { type: "geojson", data });
      m.addLayer({
        id: "guardian-route",
        type: "line",
        source: "guardian-route",
        paint: {
          "line-color": "#245ee3",
          "line-width": 5,
          "line-opacity": 0.85,
        },
      });
    }
  }

  useEffect(() => {
    let disposed = false;

    import("maplibre-gl")
      .then((gl) => {
        if (disposed || !element.current) return;
        gl.setWorkerUrl("/vendor/maplibre-gl-worker.mjs");

        try {
          const m = new gl.Map({
            container: element.current,
            style: "https://tiles.openfreemap.org/styles/liberty",
            center: [0, 20],
            zoom: 1.4,
            attributionControl: { compact: true },
          });

          map.current = m;
          m.addControl(new gl.NavigationControl({ visualizePitch: true }));
          m.addControl(new gl.FullscreenControl());

          m.on("load", () => {
            setReady(true);
            setError("");
          });

          m.on("error", () =>
            setError(
              "Map service or WebGL unavailable. Check connectivity; location remains listed below.",
            ),
          );

          m.on("dragstart", () => setFollow(false));

          m.on("style.load", () => {
            drawRoute(m, routeRef.current);

            if (
              m.getSource("openmaptiles") &&
              !m.getLayer("guardian-buildings")
            )
              m.addLayer({
                id: "guardian-buildings",
                type: "fill-extrusion",
                source: "openmaptiles",
                "source-layer": "building",
                minzoom: 14,
                paint: {
                  "fill-extrusion-color": "#9bb4bd",
                  "fill-extrusion-height": [
                    "coalesce",
                    ["get", "render_height"],
                    0,
                  ],
                  "fill-extrusion-base": [
                    "coalesce",
                    ["get", "render_min_height"],
                    0,
                  ],
                  "fill-extrusion-opacity": 0.65,
                },
              });
          });
        } catch (e) {
          setError(e instanceof Error ? e.message : "Map unsupported");
        }
      })
      .catch(() => setError("Map library unavailable"));

    return () => {
      disposed = true;
      map.current?.remove();
      map.current = null;
      if (watch.current !== null)
        navigator.geolocation.clearWatch(watch.current);
    };
  }, []);

  useEffect(() => {
    if (ready)
      map.current?.setStyle(`https://tiles.openfreemap.org/styles/${theme}`);
  }, [theme]);

  useEffect(() => {
    if (!ready || !actual || !map.current) return;

    let cancelled = false;

    import("maplibre-gl").then((gl) => {
      if (cancelled || !map.current) return;

      if (!marker.current)
        marker.current = new gl.Marker({ color: gps ? "#00877a" : "#2468e8" })
          .setLngLat([actual.longitude, actual.latitude])
          .setPopup(
            new gl.Popup().setText(
              gps ? "Vehicle GPS" : "Browser device location — not vehicle GPS",
            ),
          )
          .addTo(map.current);

      marker.current.setLngLat([actual.longitude, actual.latitude]);

      if (follow)
        map.current.easeTo({
          center: [actual.longitude, actual.latitude],
          zoom: Math.max(14, map.current.getZoom()),
          duration: 500,
        });
    });
    return () => {
      cancelled = true;
    };
  }, [actual?.observed_at, ready, follow]);

  useEffect(() => {
    if (!ready || !map.current) return;

    let cancelled = false;

    import("maplibre-gl").then((gl) => {
      if (cancelled || !map.current) return;

      hazards.current.forEach((m) => m.remove());
      hazards.current = [];

      for (const event of events
        .filter((e) => e.type.startsWith("road_") && e.location)
        .slice(0, 50))
        hazards.current.push(
          new gl.Marker({ color: "#c35c00" })
            .setLngLat([event.location.longitude, event.location.latitude])
            .setPopup(
              new gl.Popup().setText(
                `${event.type} · ${event.severity} · ${time(event.observed_at)} · Observing vehicle only, ±${event.location.accuracy}m. Hazard position unknown. Rule: ${event.rule}`,
              ),
            )
            .addTo(map.current),
        );
    });
    return () => {
      cancelled = true;
    };
  }, [eventRevision, ready]);

  useEffect(() => {
    if (ready && map.current) drawRoute(map.current, route);
  }, [route, ready]);

  function locate() {
    if (watch.current !== null) {
      navigator.geolocation.clearWatch(watch.current);
      watch.current = null;
      setWatching(false);
      return;
    }

    if (!navigator.geolocation) {
      setGeoError("Geolocation unsupported");
      return;
    }

    setGeoError("");
    setWatching(true);

    watch.current = navigator.geolocation.watchPosition(
      (p) => {
        void api(`/vehicles/${vehicle}/location`, {
          method: "POST",
          body: JSON.stringify({
            latitude: p.coords.latitude,
            longitude: p.coords.longitude,
            accuracy: p.coords.accuracy,
            observed_at: new Date(p.timestamp).toISOString(),
          }),
        }).catch((e) => setGeoError(e.message));

        map.current?.easeTo({
          center: [p.coords.longitude, p.coords.latitude],
          zoom: 15,
        });
      },
      (e) => {
        setGeoError(e.message);
        setWatching(false);
        if (watch.current !== null)
          navigator.geolocation.clearWatch(watch.current);
        watch.current = null;
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
  }

  async function requestRoute(e: React.FormEvent) {
    e.preventDefault();
    setRouting(true);
    setGeoError("");
    try {
      const result = await api(`/vehicles/${vehicle}/route`, {
        method: "POST",
        body: JSON.stringify({
          latitude: Number(destination.latitude),
          longitude: Number(destination.longitude),
        }),
      });
      setRoute(result.geometry);
    } catch (e) {
      setGeoError((e as Error).message);
    } finally {
      setRouting(false);
    }
  }

  return (
    <section className="g-card g-map-card">
      <div className="g-card-head">
        <div>
          <span className="g-eyebrow">SPATIAL AWARENESS</span>
          <h2>Location & road context</h2>
        </div>
        <span className="g-tag">
          {gps ? "Vehicle GPS" : "Vehicle GPS unavailable"}
        </span>
      </div>

      <div
        className="g-map"
        ref={element}
        aria-label="Interactive real street map"
      />

      <div className="g-toolbar">
        <button
          onClick={() => {
            setThree(!three);
            map.current?.easeTo({
              pitch: three ? 0 : 60,
              bearing: three ? 0 : -20,
            });
          }}
        >
          {three ? "Switch to 2D" : "3D buildings"}
        </button>
        <button
          disabled={!actual}
          onClick={() =>
            map.current?.easeTo({
              center: [actual.longitude, actual.latitude],
              zoom: 16,
            })
          }
        >
          Re-centre
        </button>
        <label>
          <input
            type="checkbox"
            checked={follow}
            onChange={(e) => setFollow(e.target.checked)}
          />{" "}
          Follow source
        </label>
        <label>
          Theme{" "}
          <select value={theme} onChange={(e) => setTheme(e.target.value)}>
            <option value="liberty">Streets</option>
            <option value="bright">Bright</option>
          </select>
        </label>
        <button onClick={locate}>
          {watching ? "Stop location sharing" : "Use browser location"}
        </button>
      </div>

      <p className="g-muted">
        {actual
          ? `${gps ? "Vehicle GPS" : "Browser device location"}: ${actual.latitude.toFixed(5)}, ${actual.longitude.toFixed(5)} · ±${actual.accuracy.toFixed(0)} m · ${time(actual.observed_at)} · ${Date.now() - Date.parse(actual.observed_at) > 30000 ? "STALE" : "recent"}`
          : "World overview. No location source enabled; no vehicle position is assumed."}
      </p>

      <details className="g-route-form">
        <summary>Route to a configured destination</summary>
        <p className="g-muted">
          Requires fresh vehicle GPS and a trusted OSRM-compatible routing
          service. Coordinates are sent only to your configured provider.
        </p>
        <form onSubmit={requestRoute} className="g-toolbar">
          <label>
            Destination latitude
            <input
              required
              type="number"
              min={-90}
              max={90}
              step="any"
              value={destination.latitude}
              onChange={(e) =>
                setDestination({ ...destination, latitude: e.target.value })
              }
            />
          </label>
          <label>
            Destination longitude
            <input
              required
              type="number"
              min={-180}
              max={180}
              step="any"
              value={destination.longitude}
              onChange={(e) =>
                setDestination({ ...destination, longitude: e.target.value })
              }
            />
          </label>
          <button disabled={routing}>
            {routing ? "Requesting…" : "Get route"}
          </button>
        </form>
      </details>

      <p className="g-muted">
        {gps
          ? `Vehicle telemetry: ${gps.speed == null ? "speed unavailable" : (gps.speed * 3.6).toFixed(1) + " km/h"} · ${gps.heading == null ? "heading unavailable" : gps.heading.toFixed(0) + "°"}. `
          : ""}
        3D buildings depend on map coverage and zoom. Routes require a
        configured routing adapter and destination. Road markers show
        observation positions only.
      </p>
      {(error || geoError) && (
        <p role="alert" className="g-error">
          {error || geoError}
        </p>
      )}
    </section>
  );
}
