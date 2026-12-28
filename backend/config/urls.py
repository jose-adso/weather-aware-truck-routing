from django.urls import path

from routing.views import PlacesView, PlanView

urlpatterns = [
    path("api/places", PlacesView.as_view()),
    path("api/plan", PlanView.as_view()),
]
