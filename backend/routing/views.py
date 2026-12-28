from datetime import datetime, timedelta, timezone

from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from .planner import TripError, plan_trip
from .providers import UpstreamError, search_places
from .text import both

MAX_DAYS_AHEAD = 10  # The trip itself must also fit inside the 16-day forecast.


class PlaceSerializer(serializers.Serializer):
    lon = serializers.FloatField(min_value=-180, max_value=180)
    lat = serializers.FloatField(min_value=-85, max_value=85)


class PlanSerializer(serializers.Serializer):
    origin = PlaceSerializer()
    destination = PlaceSerializer()
    departure = serializers.DateTimeField(default_timezone=timezone.utc)
    load_lb = serializers.IntegerField(min_value=0, max_value=150_000)
    interval_mi = serializers.ChoiceField(choices=(10, 25, 50))

    def validate_departure(self, value):
        value = value.astimezone(timezone.utc)
        now = datetime.now(timezone.utc)
        if value < now - timedelta(hours=1):
            raise serializers.ValidationError(both("Elige una salida futura.", "Choose a departure in the future."))
        if value > now + timedelta(days=MAX_DAYS_AHEAD):
            raise serializers.ValidationError(both(
                f"Elige una salida dentro de los próximos {MAX_DAYS_AHEAD} días.",
                f"Choose a departure within {MAX_DAYS_AHEAD} days.",
            ))
        return value


def first_message(errors):
    while isinstance(errors, (dict, list)):
        errors = next(iter(errors.values())) if isinstance(errors, dict) else errors[0]
    return str(errors)


class PlanView(APIView):
    throttle_scope = "plan"

    def post(self, request):
        form = PlanSerializer(data=request.data)
        if not form.is_valid():
            return Response({"error": first_message(form.errors)}, status=400)
        data = form.validated_data
        try:
            return Response(plan_trip(
                (data["origin"]["lon"], data["origin"]["lat"]),
                (data["destination"]["lon"], data["destination"]["lat"]),
                data["departure"],
                data["load_lb"],
                data["interval_mi"],
            ))
        except TripError as error:
            return Response({"error": str(error)}, status=422)
        except UpstreamError as error:
            return Response({"error": str(error)}, status=502)


class PlacesView(APIView):
    throttle_scope = "places"

    def get(self, request):
        query = request.query_params.get("q", "").strip()[:120]
        if len(query) < 3:
            return Response({"places": []})
        try:
            return Response({"places": search_places(query)})
        except UpstreamError as error:
            return Response({"error": str(error)}, status=502)
