FROM ghcr.io/librechat-ai/librechat-rag-api-dev-lite@sha256:e58c8dfd36a8bdfcfc5edf4ece2649892bc413d69c1b439ec0711300d4032735
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.8.0 \
 && pip install --no-cache-dir sentence_transformers==3.1.1 langchain-huggingface==1.2.2
ENV HF_HUB_DISABLE_TELEMETRY=1 TOKENIZERS_PARALLELISM=false OMP_NUM_THREADS=4

# Keep the ABI used by the base image document parsers (pandas).
RUN pip install --no-cache-dir numpy==1.26.4 scipy==1.14.1 scikit-learn==1.5.2
