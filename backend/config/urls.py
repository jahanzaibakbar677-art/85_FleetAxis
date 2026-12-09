from django.urls import include, path

from fleet.api.views import build_urlpatterns

urlpatterns = [path("api/v1/", include(build_urlpatterns()))]
