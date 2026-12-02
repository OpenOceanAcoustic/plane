# Copyright (c) 2026 OpenOceanAcoustic and contributors. SPDX-License-Identifier: AGPL-3.0-only

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("lab", "0038_monthly_payroll")]

    operations = [
        migrations.AddField(
            model_name="cashbounty",
            name="reward_tiers",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name="cashbounty",
            name="selected_reward_tier",
            field=models.CharField(blank=True, default="", max_length=100),
        ),
    ]
