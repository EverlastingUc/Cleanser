<script setup lang="ts">
import { receipt } from "../orders/total";

const { total } = receipt([250, 350]);
</script>

<template>
  <p>Order total {{ total }}</p>
</template>
