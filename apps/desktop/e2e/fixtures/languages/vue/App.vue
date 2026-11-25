<script setup lang="ts">
import { ref } from 'vue';
const count = ref<number>(0);
const name = 'strukt';
count.value = 'x';
</script>

<template>
  <button @click="count++">{{ name }} {{ count }}</button>
</template>
