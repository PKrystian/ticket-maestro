"""Bezpiecznik budżetu: odłącza konto rozliczeniowe od projektu, gdy koszt >= kwota budżetu.

Wyzwalany przez wiadomości Pub/Sub wysyłane przez Cloud Billing Budget.
Po odłączeniu rozliczeń wszystkie płatne usługi projektu (Cloud Run, Firestore, Cloud Build...)
przestają działać. Żeby przywrócić projekt, ręcznie podłącz konto rozliczeniowe w konsoli.
"""

import base64
import json
import os

import functions_framework
from google.cloud import billing_v1

PROJECT_ID = os.environ["TARGET_PROJECT_ID"]
DRY_RUN = os.environ.get("DRY_RUN", "false").lower() == "true"
PROJECT_NAME = f"projects/{PROJECT_ID}"

client = billing_v1.CloudBillingClient()


@functions_framework.cloud_event
def stop_billing(cloud_event):
    payload = json.loads(base64.b64decode(cloud_event.data["message"]["data"]).decode("utf-8"))
    cost = float(payload.get("costAmount", 0))
    budget = float(payload.get("budgetAmount", 0))
    currency = payload.get("currencyCode", "")
    print(f"Budżet: koszt {cost} {currency} / limit {budget} {currency}")

    if budget <= 0 or cost < budget:
        print("Limit nie został osiągnięty - nic nie robię.")
        return

    info = client.get_project_billing_info(name=PROJECT_NAME)
    if not info.billing_enabled:
        print("Rozliczenia są już wyłączone.")
        return

    if DRY_RUN:
        print(f"DRY_RUN: odłączyłbym rozliczenia od {PROJECT_NAME}.")
        return

    client.update_project_billing_info(
        name=PROJECT_NAME,
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )
    print(f"Rozliczenia odłączone od {PROJECT_NAME}.")
