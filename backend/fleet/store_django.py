"""Django ORM implementation of the store interface in fleet.core.store."""

from django.db import transaction
from django.db.models import Q

from . import models

MODELS = {m._meta.db_table: m for m in models.ALL_MODELS}


class DjangoStore:
    def atomic(self):
        return transaction.atomic()

    def insert(self, table, values):
        obj = MODELS[table].objects.create(**values)
        return self.get(table, obj.pk)

    def get(self, table, pk, for_update=False):
        query = MODELS[table].objects.filter(pk=pk)
        if for_update:
            query = query.select_for_update()
        return query.values().first()

    def update(self, table, pk, values):
        if values:
            MODELS[table].objects.filter(pk=pk).update(**values)
        return self.get(table, pk)

    def delete(self, table, pk):
        MODELS[table].objects.filter(pk=pk).delete()

    def select(self, table, **filters):
        return list(MODELS[table].objects.filter(**filters).order_by("id").values())

    def query(self, table, filters, search=None, search_fields=(), order="-id", offset=0, limit=20):
        query = MODELS[table].objects.filter(**filters)
        if search and search_fields:
            condition = Q()
            for field in search_fields:
                condition |= Q(**{f"{field}__icontains": search})
            query = query.filter(condition)
        rows = query.order_by(order, "-id" if order.startswith("-") else "id").values()
        return query.count(), list(rows[offset : offset + limit])
