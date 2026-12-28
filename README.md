# Clear Haul: weather-aware truck routing

Enter a trip, a departure time and a load weight. The app compares three routes using the weather
the truck will meet **when it gets to each point**, and recommends the safest one.

**Live app:** https://weather-aware-truck-routing-blush-six.vercel.app

React, TypeScript and MapLibre in the browser. Django REST Framework on the server. No API keys and no database.

## Run it

You need Python 3.12+ and Node 22+.

```bash
# Terminal 1
cd backend
python -m venv .venv
.venv/bin/pip install -r ../requirements.txt       # Windows: .venv\Scripts\pip
DJANGO_DEBUG=1 .venv/bin/python manage.py runserver   # PowerShell: $env:DJANGO_DEBUG=1 first

# Terminal 2
cd frontend
npm install
npm run dev                                       # http://localhost:5173
```

Tests: `python manage.py test` in `backend` (also with `DJANGO_DEBUG=1`), `npm test` in `frontend`.

## How it works

1. **Routes.** OSRM returns its own alternatives. On long trips it often returns only one, so the server
   asks for routes through points beside the direct line. It drops a candidate that shares over 70% of
   its road with one already chosen, takes over 1.5 times the fastest time, or doubles back on itself.
   If fewer than three pass, the best of the dropped ones fill in.
2. **Checkpoints.** One every 10, 25 or 50 miles, plus origin and destination. Each ETA is the departure
   plus the driving time OSRM gives for the road segments up to that point.
3. **Weather.** Open-Meteo's hourly forecast is read at each ETA. Wind is interpolated between hours.
   Rain and snow are hourly totals, so the hour that contains the ETA is used.
4. **Risk.** `backend/routing/risk.py` holds the thresholds and load rules. The worst hazard decides.
5. **Recommendation.** Fewest Severe miles, then fewest High miles, then lowest average risk, then
   shortest time. The reason shown names the first criterion that separated the top two routes.
6. **Heatmap.** Up to 110 forecast points cover the corridor for 48 hours. The browser works out once
   how they blend into each pixel, so moving the slider only repeats a weighted sum.

## Decisions where the brief leaves room

- **No Travel miles rank before Severe miles.** If every route has some, the app recommends none and says so.
- **Shared limits go to the higher level** (0.25 in/hr of rain is High). Exactly 1.00 in/hr of rain and
  3.0 in/hr of snow stay Severe, because the table puts No Travel *above* those values.
- **Risk miles.** Each checkpoint represents the road up to halfway to its neighbours.
- **Average risk** is the mile-weighted mean of the levels, from 0 (Low) to 4 (No Travel).
- **Wind** means sustained wind at 10 m, not gusts.
- **A gap in the forecast is an error**, never calm weather.

## Limits

- OSRM's public server models a car. Speeds are capped at 65 mph, but bridge heights, weight limits and
  truck bans are not checked. A production version needs a truck routing engine.
- ETAs are driving time only. They do not include rest breaks or hours-of-service rules.
- The heatmap blends between forecast points, so it can look softer than the exact value at a checkpoint.
- The interface is in Spanish, with the English text beside it in quotes.
- Times are shown in the browser's time zone.
- The free APIs have rate limits. Trips needing over 480 checkpoints must use a wider interval.

## Deploy

`vercel.json` builds the frontend and serves Django from `api/index.py`. Set the two variables in `.env.example`.

Data: OpenStreetMap contributors, OpenFreeMap, OSRM, Photon, Open-Meteo.
