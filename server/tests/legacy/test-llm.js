import { checkOllamaStatus, enhanceBulletStar, pickBestOllamaModel } from './llm.js';

async function runLlmTest() {
  console.log('--- Iniciando Test de Módulo LLM ---');
  let exitCode = 0;

  try {
    // 1. Verificar estado de Ollama local
    console.log('Verificando conexión con Ollama...');
    const status = await checkOllamaStatus();
    console.log('Conexión con Ollama local:', status.running ? 'CONECTADO' : 'DESCONECTADO');

    if (status.running) {
      console.log('Modelos locales instalados detectados:', status.models.map(m => m.name).join(', ') || 'Ninguno');

      if (status.models.length) {
        // Elegir el mejor modelo REALMENTE instalado (gemma4:12b es el estándar del proyecto)
        const best = pickBestOllamaModel(status.models);
        console.log(`Modelo elegido para la prueba: ${best} (estándar del proyecto: gemma4:12b)`);
        console.log('Probando optimización STAR Catalyst...');
        const original = 'Desarrollé la página web y arreglé algunos fallos.';
        const enhanced = await enhanceBulletStar(original, 'Frontend Developer', { provider: 'ollama', model: best });
        console.log('\nTexto Original:', original);
        console.log('Texto Optimizado STAR:', enhanced);
        console.log('\n✅ Éxito: La inferencia local de Ollama responde correctamente.');
      } else {
        console.log('ℹ️ No hay modelos instalados. Descarga el modelo estándar del proyecto "gemma4:12b" desde la interfaz del LLM Hub para probar la inferencia local.');
      }
    } else {
      console.log('ℹ️ Nota: Ollama no está ejecutándose localmente. Se omitió la prueba de inferencia local de Ollama.');
    }

    console.log('--- Test de Módulo LLM finalizado ---');
  } catch (error) {
    console.error('❌ Error durante el test de LLM:', error.message);
    exitCode = 1;
  } finally {
    process.exit(exitCode);
  }
}

runLlmTest();
