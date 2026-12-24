<script lang="ts">
  let { compact = false }: { compact?: boolean } = $props();
</script>

<span class={["brand", { compact }]}>
  <svg aria-hidden="true" viewBox="0 0 100 100">
    {#each ['#CE2147', '#CE2147', '#E79908', '#078069', '#078069', '#E79908'] as color, i}
      <path fill={color} transform={`rotate(${i * 60} 50 50)`}
        d="M36 49V44C36 19 46 0 61 0H64V5C64 30 54 49 39 49Z" />
    {/each}
  </svg>
  Kantu
</span>

<style>
  .brand {
    display: inline-flex;
    align-items: center;
    gap: .22em;
    font: bold 2.8rem/1 var(--display);
    letter-spacing: -.065em;
  }
  .compact { font-size: clamp(1.55rem, 4vw, 1.85rem); }
  svg { width: 1em; height: 1em; }
</style>
