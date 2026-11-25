<script lang="ts">
  let count: number = 0;
  const name = 'strukt';
  count = 'x';
</script>

<button on:click={() => count++}>{name} {count}</button>
